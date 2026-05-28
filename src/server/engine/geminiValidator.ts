import { GoogleGenAI, Type, Schema } from '@google/genai';
import { globalState, addLog } from '../state.js';
import { sendTelegramAlert } from '../telegram.js';

export async function validateWithGeminiStrict(price: number, direction: 'BUY' | 'SELL', entryPrice: number, currentAtr: number) {
  const apiKey = globalState.settings.geminiApiKey || process.env.GEMINI_API_KEY;
  if (!apiKey) return { status: 'SCANNING', signal: 'WAIT', confidence: 0, reason: 'No Gemini API Key' };
  
  const ai = new GoogleGenAI({ apiKey });
  const maxRetries = 2;
  const retryDelay = 3000;

  const modeContext = globalState.settings.mode || 'AGGRESSIVE';

  const prompt = `You are a real XAUUSD HIGH WIN-RATE SMC SCALPING ENGINE. Focus on accuracy (50%-70% win rate).
The context is mode: ${modeContext}. Only evaluate against the selected mode.

MODE: AGGRESSIVE SCALPING (Momentum)
Trend timeframe: M5. Setup timeframe: M1.
Flow:
1. Detect clear liquidity sweep (BSL/SSL).
2. Detect strong displacement and CHOCH.
3. Detect clear FVG.
4. Wait for retest.
5. Enter on rejection.

Rules: High frequency. Risk: Max RR 1:1.5 to 1:2.

MODE: CONSERVATIVE SCALPING (High Probability)
Trend timeframe: M15/H1. Setup timeframe: M5. Entry timeframe: M1.
Flow:
1. Strict alignment with M15 trend.
2. Price sweeps significant M15 liquidity.
3. Strong M5 CHOCH with displacement.
4. Retest into premium/discount OB/FVG.
5. M1 candlestick confirmation (Engulfing/Pinbar).

Rules: Low frequency, high accuracy. Risk: RR 1:1.5 to 1:2.

Debug reasons must be exact if rejected (e.g. "wick too long", "ATR filter failed", "invalid sweep").
Only active during London & New York sessions.

Current Setup Context:
Active Mode: ${modeContext}
Direction: ${direction}
Potential Entry: ${entryPrice.toFixed(3)}
Current Price: ${price.toFixed(3)}
ATR: ${currentAtr.toFixed(2)}.

Evaluate the setup completely and emit structured data representing the conclusion.
If the signal is not fully validated or conditions are suboptimal, output signal="WAIT" and provide the reason.`;

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
        status: { type: Type.STRING },
        signal: { type: Type.STRING },
        mode: { type: Type.STRING },
        entry: { type: Type.NUMBER },
        sl: { type: Type.NUMBER },
        tp1: { type: Type.NUMBER },
        tp2: { type: Type.NUMBER },
        tp3: { type: Type.NUMBER },
        rr: { type: Type.NUMBER },
        confidence: { type: Type.NUMBER },
        liquiditySweep: { type: Type.BOOLEAN },
        bos: { type: Type.BOOLEAN },
        choch: { type: Type.BOOLEAN },
        ob: { type: Type.BOOLEAN },
        fvg: { type: Type.BOOLEAN },
        retest: { type: Type.BOOLEAN },
        valid: { type: Type.BOOLEAN },
        reason: { type: Type.STRING }
    },
    required: ["status", "signal", "mode", "entry", "sl", "tp1", "tp2", "tp3", "rr", "confidence", "valid", "reason"]
  };

  let isQuotaExceeded = false;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: prompt,
          config: {
              responseMimeType: 'application/json',
              responseSchema: responseSchema,
              temperature: 0.1
          }
      });
      const text = response.text || '{}';
      const parsedObj = JSON.parse(text);
      
      return Object.assign({
          signal: 'WAIT', confidence: 0, reason: 'Parse incomplete'
      }, parsedObj);

    } catch (error: any) {
      const errMsg = error?.message || '';
      if (errMsg.includes('429') || errMsg.toUpperCase().includes('QUOTA') || errMsg.includes('TOO_MANY_REQUESTS')) {
          addLog(`[CRITICAL] AI Studio Quota Exceeded!`, 'error');
          sendTelegramAlert(`AI Studio API Quota exhausted.\nError: ${errMsg}`).catch(()=>{});
          return { signal: 'WAIT', confidence: 0, reason: 'Quota Exceeded' };
      }
      if (attempt <= maxRetries) {
        addLog(`Gemini error (${errMsg}), retrying...`, 'warn');
        await new Promise(res => setTimeout(res, retryDelay));
      } else {
        return { signal: 'WAIT', confidence: 0, reason: 'API Error' };
      }
    }
  }
  return { signal: 'WAIT', confidence: 0, reason: 'API Error' };
}
