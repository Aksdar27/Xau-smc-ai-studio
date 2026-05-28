import { globalState, addLog, broadcastState } from '../state.js';
import { sendTelegramSignal } from '../telegram.js';
import { addFirebaseSignal } from '../db.js';
import { Signal, SmcState } from '../../types.js';

import { isSessionValid } from './session.js';
import { updateWilderATR, isVolatilityValid, currentWilderAtr } from './volatility.js';
import { isTradingAllowed } from './risk.js';
import { validateWithGeminiStrict } from './geminiValidator.js';
import { checkOpenTrades } from './analytics.js';
import { 
    m1Candles, m5Candles, m15Candles, 
    updateCandles, detectHTFTrend, getPivots, validateBOS 
} from './marketStructure.js';

let lastGeminiCallTime = 0;
let geminiCooldownMs = 30000;

export function processSMCLogic(price: number, timestamp: number = Date.now()) {
    // 1. Update basic candle tracking
    updateCandles(price, timestamp);
    
    // 2. Check Open Trades Logic
    checkOpenTrades(price);

    // Bootstrap SMC state if empty
    if (!globalState.smcState) {
        globalState.smcState = {
            step: 'SCANNING',
            currentM15Trend: 'NEUTRAL',
            activeSetup: null,
            sweepPrice: null,
            bosPrice: null,
            fvgZone: null,
            obZone: null,
            recentHigh: null,
            recentLow: null
        };
    }

    const state = globalState.smcState;
    const mode = globalState.settings.mode || 'AGGRESSIVE';
    
    state.currentM15Trend = detectHTFTrend();
    const atr = updateWilderATR(m15Candles);

    // Hard Reject Filters evaluated upfront in SCANNING to avoid wasting states
    if (state.step === 'SCANNING') {
        if (!isSessionValid() || !isVolatilityValid(atr)) {
            // Wait silently until valid
            return;
        }

        if (m5Candles.length >= 5) {
            const { ph, pl } = getPivots(m5Candles);
            if (ph && pl) {
                state.recentHigh = ph;
                state.recentLow = pl;
                state.step = 'WAITING_SWEEP';
            }
        }
    } 
    else if (state.step === 'WAITING_SWEEP' && state.recentHigh && state.recentLow) {
        if (price > state.recentHigh) {
            // Only sweep if HTF aligns perfectly in CONSERVATIVE
            if (!(mode === 'CONSERVATIVE' && state.currentM15Trend === 'BEARISH')) {
                state.activeSetup = 'SELL';
                state.sweepPrice = price;
                state.step = 'WAITING_BOS';
                addLog(`[${mode}] BSL Sweep above ${state.recentHigh.toFixed(2)}`, 'info');
            }
        } else if (price < state.recentLow) {
            if (!(mode === 'CONSERVATIVE' && state.currentM15Trend === 'BULLISH')) {
                state.activeSetup = 'BUY';
                state.sweepPrice = price;
                state.step = 'WAITING_BOS';
                addLog(`[${mode}] SSL Sweep below ${state.recentLow.toFixed(2)}`, 'info');
            }
        } else {
            // Update pivots actively
            if (m5Candles.length >= 5) {
                const { ph, pl } = getPivots(m5Candles);
                if (ph) state.recentHigh = ph;
                if (pl) state.recentLow = pl;
            }
        }
    } 
    else if (state.step === 'WAITING_BOS') {
        const displacement = atr * 0.8; // require solid displacement
        
        // Use Strict body confirmation for BOS
        if (state.activeSetup === 'SELL') {
            const level = state.sweepPrice! - displacement;
            if (price < level && m1Candles.length > 0 && validateBOS(m1Candles[m1Candles.length - 1], level, 'DOWN')) {
                state.bosPrice = price;
                state.step = 'WAITING_FVG';
                addLog(`[${mode}] CHoCH / Displacement Confirmed (Bearish)`, 'info');
            }
        } else if (state.activeSetup === 'BUY') {
            const level = state.sweepPrice! + displacement;
            if (price > level && m1Candles.length > 0 && validateBOS(m1Candles[m1Candles.length - 1], level, 'UP')) {
                state.bosPrice = price;
                state.step = 'WAITING_FVG';
                addLog(`[${mode}] CHoCH / Displacement Confirmed (Bullish)`, 'info');
            }
        }

        // Invalidation Logic
        if (state.activeSetup === 'SELL' && price > state.sweepPrice! + atr * 2) {
             state.step = 'SCANNING';
             addLog(`[${mode}] Setup invalidated: Price pushed too high`, 'warn');
        } else if (state.activeSetup === 'BUY' && price < state.sweepPrice! - atr * 2) {
             state.step = 'SCANNING';
             addLog(`[${mode}] Setup invalidated: Price pushed too low`, 'warn');
        }
    } 
    else if (state.step === 'WAITING_FVG') {
        let fvgFound = false;
        if (m1Candles.length >= 3) {
            for (let i = m1Candles.length - 2; i > m1Candles.length - 5 && i >= 1; i--) {
                const c1 = m1Candles[i-1];
                const c3 = m1Candles[i+1];
                if (!c1 || !c3) continue;
                
                // Hard Reject: FVG too small (Must be at least 15% of ATR)
                const minFvgSize = atr * 0.15;

                if (state.activeSetup === 'SELL' && c1.low > c3.high && (c1.low - c3.high) > minFvgSize) {
                    state.fvgZone = { top: c1.low, bottom: c3.high };
                    fvgFound = true;
                    break;
                } else if (state.activeSetup === 'BUY' && c1.high < c3.low && (c3.low - c1.high) > minFvgSize) {
                    state.fvgZone = { top: c3.low, bottom: c1.high };
                    fvgFound = true;
                    break;
                }
            }
        }
        
        if (fvgFound) {
             state.step = 'WAITING_RETEST';
             addLog(`[${mode}] Valid FVG gap detected. Waiting for retest.`, 'info');
        } else {
             if (state.activeSetup === 'SELL' && price < state.bosPrice! - atr * 2.5) state.step = 'SCANNING';
             if (state.activeSetup === 'BUY' && price > state.bosPrice! + atr * 2.5) state.step = 'SCANNING';
        }
    } 
    else if (state.step === 'WAITING_RETEST' && state.fvgZone) {
        const inRetestZone = state.activeSetup === 'SELL' ? 
            (price >= state.fvgZone.bottom && price <= state.fvgZone.top + (atr * 0.5)) :
            (price <= state.fvgZone.top && price >= state.fvgZone.bottom - (atr * 0.5));

        if (inRetestZone) {
            state.step = 'VALIDATING';
            addLog(`[${mode}] Retest tapped premium FVG zone. Triggering AI validator.`, 'info');
            runValidationAndSignal(price, state.activeSetup, price, atr);
        }
        
        if (state.activeSetup === 'SELL' && price < state.bosPrice! - atr * 1.5) {
             state.step = 'SCANNING';
             addLog(`[${mode}] Missed FVG Retest. Setup expired.`, 'warn');
        } else if (state.activeSetup === 'BUY' && price > state.bosPrice! + atr * 1.5) {
             state.step = 'SCANNING';
             addLog(`[${mode}] Missed FVG Retest. Setup expired.`, 'warn');
        }
    }
}

async function runValidationAndSignal(price: number, direction: 'BUY' | 'SELL', entryPrice: number, atr: number) {
    if (!isSessionValid() || !isVolatilityValid(atr) || !isTradingAllowed()) {
        if (globalState.smcState) globalState.smcState.step = 'SCANNING';
        return;
    }

    const now = Date.now();
    if (now - lastGeminiCallTime < geminiCooldownMs) {
        addLog(`Cooldown active, skipping validation.`, 'info');
        if (globalState.smcState) globalState.smcState.step = 'SCANNING';
        return;
    }
    lastGeminiCallTime = now;

    // Trigger structured AI Validator
    const cnf = await validateWithGeminiStrict(price, direction, entryPrice, atr);
    
    if (cnf.reason === 'Quota Exceeded') {
        geminiCooldownMs = 5 * 60 * 1000;
        if (globalState.smcState) globalState.smcState.step = 'SCANNING';
        return;
    } else {
        geminiCooldownMs = 30000;
    }
    
    // Always reset state after validation attempt
    if (globalState.smcState) {
        globalState.smcState.step = 'SCANNING';
    }

    // JSON Validation Criteria Check
    if ((cnf.signal === 'BUY' || cnf.signal === 'SELL') && cnf.valid === true && cnf.confidence >= 80) {
        const risk = atr * 1.5; 
        const entry = cnf.entry || entryPrice;
        const sl = cnf.sl || (cnf.signal === 'BUY' ? entry - risk : entry + risk);
        
        const tp1 = cnf.tp1 || (cnf.signal === 'BUY' ? entry + (risk * 1.0) : entry - (risk * 1.0));
        const tp2 = cnf.tp2 || (cnf.signal === 'BUY' ? entry + (risk * 1.5) : entry - (risk * 1.5));
        const tp3 = cnf.tp3 || (cnf.signal === 'BUY' ? entry + (risk * 2.0) : entry - (risk * 2.0));
        
        const newSignal: Signal = {
            id: Date.now().toString(),
            timestamp: Date.now(),
            pair: 'XAUUSD',
            direction: cnf.signal,
            entry, sl, tp1, tp2, tp3,
            rr: cnf.rr || 1.5,
            reason: cnf.reason || 'AI validated structure setup',
            confidence: cnf.confidence,
            status: 'LIMIT_PLACED',
            mode: globalState.settings.mode || 'AGGRESSIVE'
        };

        globalState.signals.unshift(newSignal);
        if (globalState.signals.length > 20) globalState.signals.pop();
        addLog(`[${newSignal.mode}] Final Signal Approved: ${direction} at ${entry}`);
        
        sendTelegramSignal(newSignal).catch(e => console.error("Error sending tg signal", e));
        addFirebaseSignal(newSignal).catch(e => console.error("Error sending fb signal", e));
        
        broadcastState();
    } else {
        const mode = globalState.settings.mode || 'AGGRESSIVE';
        addLog(`[${mode}] AI Validation Rejected: ${cnf.reason || 'Validation conditions not met'}`, 'warn');
    }
}
