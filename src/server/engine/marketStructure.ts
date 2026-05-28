import { Candle } from '../../types.js';

export let m1Candles: Candle[] = [];
export let m5Candles: Candle[] = [];
export let m15Candles: Candle[] = [];

let currentM1: Candle | null = null;
let currentM5: Candle | null = null;
let currentM15: Candle | null = null;

export function updateCandles(price: number, timestamp: number = Date.now()) {
    const minMilli = 60 * 1000;
    
    // M1
    const m1Time = Math.floor(timestamp / minMilli) * minMilli;
    if (!currentM1 || currentM1.timestamp < m1Time) {
        if (currentM1) m1Candles.push(currentM1);
        if (m1Candles.length > 200) m1Candles.shift();
        currentM1 = { timestamp: m1Time, open: price, high: price, low: price, close: price };
    } else {
        currentM1.high = Math.max(currentM1.high, price);
        currentM1.low = Math.min(currentM1.low, price);
        currentM1.close = price;
    }
    
    // M5
    const m5Time = Math.floor(timestamp / (5 * minMilli)) * (5 * minMilli);
    if (!currentM5 || currentM5.timestamp < m5Time) {
        if (currentM5) m5Candles.push(currentM5);
        if (m5Candles.length > 200) m5Candles.shift();
        currentM5 = { timestamp: m5Time, open: price, high: price, low: price, close: price };
    } else {
        currentM5.high = Math.max(currentM5.high, price);
        currentM5.low = Math.min(currentM5.low, price);
        currentM5.close = price;
    }

    // M15
    const m15Time = Math.floor(timestamp / (15 * minMilli)) * (15 * minMilli);
    if (!currentM15 || currentM15.timestamp < m15Time) {
        if (currentM15) m15Candles.push(currentM15);
        if (m15Candles.length > 200) m15Candles.shift();
        currentM15 = { timestamp: m15Time, open: price, high: price, low: price, close: price };
    } else {
        currentM15.high = Math.max(currentM15.high, price);
        currentM15.low = Math.min(currentM15.low, price);
        currentM15.close = price;
    }
}

export function detectHTFTrend(): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
    if (m15Candles.length > 2) {
        const last = m15Candles[m15Candles.length - 1];
        const prev = m15Candles[m15Candles.length - 2];
        if (last.close > last.open && prev.close > prev.open && last.close > prev.close) {
             return 'BULLISH';
        } else if (last.close < last.open && prev.close < prev.open && last.close < prev.close) {
             return 'BEARISH';
        }
    }
    return 'NEUTRAL';
}

export function getPivots(candles: Candle[]) {
    let ph = null;
    let pl = null;
    let phWick = 0;
    let plWick = 0;
    
    for (let i = candles.length - 3; i >= 2; i--) {
        if (!ph && candles[i].high > candles[i-1].high && candles[i].high > candles[i-2].high && candles[i].high > candles[i+1].high && candles[i].high > candles[i+2].high) {
            ph = candles[i].high;
            phWick = Math.abs(candles[i].high - Math.max(candles[i].open, candles[i].close));
        }
        if (!pl && candles[i].low < candles[i-1].low && candles[i].low < candles[i-2].low && candles[i].low < candles[i+1].low && candles[i].low < candles[i+2].low) {
            pl = candles[i].low;
            plWick = Math.abs(Math.min(candles[i].open, candles[i].close) - candles[i].low);
        }
        if (ph && pl) break;
    }
    return { ph, pl, phWick, plWick };
}

export function validateBOS(candle: Candle, level: number, dir: 'UP' | 'DOWN'): boolean {
    // Body confirmation instead of just wick interaction
    const bodyTop = Math.max(candle.open, candle.close);
    const bodyBottom = Math.min(candle.open, candle.close);
    
    if (dir === 'UP') {
        return bodyTop > level; // candle body must close/be above level
    } else {
        return bodyBottom < level; // candle body must close/be below level
    }
}
