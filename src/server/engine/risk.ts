import { globalState, addLog } from '../state.js';
import { RiskStats } from '../../types.js';

export const riskConfig = {
    maxDailyLoss: 5, // 5 trades loss
    maxConsecutiveLosses: 3,
    cooldownMs: 15 * 60 * 1000, // 15 mins
    maxTradesPerSession: 8
};

export function updateRiskStats(result: 'WIN' | 'LOSS' | 'BREAKEVEN') {
    if (!globalState.riskStats) {
        resetRiskStats();
    }
    
    const stats = globalState.riskStats!;
    stats.lastTradeTime = Date.now();
    
    if (result === 'LOSS') {
        stats.dailyLoss += 1;
        stats.consecutiveLosses += 1;
    } else if (result === 'WIN') {
        stats.consecutiveLosses = 0;
    }
    
    if (stats.dailyLoss >= riskConfig.maxDailyLoss || stats.consecutiveLosses >= riskConfig.maxConsecutiveLosses) {
        stats.drawdownLock = true;
        addLog(`DRAWDOWN LOCK ENGAGED! Trading paused to protect capital.`, 'warn');
    }
}

export function resetRiskStats() {
    globalState.riskStats = {
        dailyLoss: 0,
        consecutiveLosses: 0,
        drawdownLock: false,
        tradesToday: 0,
        lastTradeTime: 0
    };
    addLog(`Risk statistics reset for new session`, 'info');
}

export function isTradingAllowed(): boolean {
    if (!globalState.riskStats) {
        resetRiskStats();
    }
    
    const stats = globalState.riskStats!;
    
    if (stats.drawdownLock) {
        addLog(`Rejected: Drawdown limit reached.`, 'warn');
        return false;
    }
    
    if (Date.now() - stats.lastTradeTime < riskConfig.cooldownMs) {
        addLog(`Rejected: Cooldown active.`, 'warn');
        return false;
    }
    
    return true;
}
