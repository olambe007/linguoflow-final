
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { Language, TranslationEntry } from './types';
import { decode, decodeAudioData, createBlob } from './services/audioUtils';

const SUPPORTED_LANGUAGES = [
  { key: Language.ENGLISH, label: 'Anglais', flag: '🇺🇸', code: 'en' },
  { key: Language.DUTCH, label: 'Néerlandais', flag: '🇳🇱', code: 'nl' },
  { key: Language.UKRAINIAN, label: 'Ukrainien', flag: '🇺🇦', code: 'uk' },
  { key: Language.SPANISH, label: 'Espagnol', flag: '🇪🇸', code: 'es' },
  { key: Language.THAI, label: 'Thaï', flag: '🇹🇭', code: 'th' },
  { key: Language.RUSSIAN, label: 'Russe', flag: '🇷🇺', code: 'ru' },
  { key: Language.ITALIAN, label: 'Italien', flag: '🇮🇹', code: 'it' },
  { key: Language.GERMAN, label: 'Allemand', flag: '🇩🇪', code: 'de' },
];

const App: React.FC = () => {
  const [targetLang, setTargetLang] = useState<Language>(Language.ENGLISH);
  const [isActive, setIsActive] = useState(false);
  const [history, setHistory] = useState<TranslationEntry[]>([]);
  const [isFaceToFace, setIsFaceToFace] = useState(false);
  const [liveTranscription, setLiveTranscription] = useState<{ user: string; model: string }>({ user: '', model: '' });
  
  // Audio Refs
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionRef = useRef<any>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const analyzerRef = useRef<AnalyserNode | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  // Transcription Buffers
  const currentInputTranscription = useRef('');
  const currentOutputTranscription = useRef('');

  const stopSession = useCallback(async () => {
    if (sessionRef.current) {
      await sessionRef.current.close();
      sessionRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }
    setIsActive(false);
    setLiveTranscription({ user: '', model: '' });
  }, []);

  const drawVisualizer = () => {
    if (!analyzerRef.current || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyzerRef.current.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const renderFrame = () => {
      animationFrameRef.current = requestAnimationFrame(renderFrame);
      analyzerRef.current!.getByteFrequencyData(dataArray);

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const barWidth = (canvas.width / bufferLength) * 2.5;
      let barHeight;
      let x = 0;

      for (let i = 0; i < bufferLength; i++) {
        barHeight = (dataArray[i] / 255) * canvas.height;
        ctx.fillStyle = `rgb(37, 99, 235, ${dataArray[i] / 255})`;
        ctx.fillRect(x, canvas.height - barHeight, barWidth, barHeight);
        x += barWidth + 1;
      }
    };
    renderFrame();
  };

  const startSession = async () => {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      if (!inputAudioCtxRef.current) inputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      if (!outputAudioCtxRef.current) outputAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });

      await inputAudioCtxRef.current.resume();
      await outputAudioCtxRef.current.resume();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      // Setup Visualizer
      const source = inputAudioCtxRef.current.createMediaStreamSource(stream);
      const analyzer = inputAudioCtxRef.current.createAnalyser();
      analyzer.fftSize = 256;
      source.connect(analyzer);
      analyzerRef.current = analyzer;
      drawVisualizer();

      const systemInstruction = `Tu es un interprète bidirectionnel temps réel. 
      Ta mission : Traduire entre le Français et le ${targetLang}.
      - Si tu entends du Français : Traduis en ${targetLang} et parle en ${targetLang}.
      - Si tu entends du ${targetLang} : Traduis en Français et parle en Français.
      RÈGLES STRICTES :
      1. Ne dis JAMAIS rien d'autre que la traduction. Pas de commentaires, pas de "Voici la traduction".
      2. Sois extrêmement rapide et fluide.
      3. Si tu ne comprends pas, traduis au mieux ou garde le silence.`;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        callbacks: {
          onopen: () => {
            setIsActive(true);
            const scriptProcessor = inputAudioCtxRef.current!.createScriptProcessor(4096, 1, 1);
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createBlob(inputData);
              sessionPromise.then((session) => {
                if (sessionRef.current) {
                  session.sendRealtimeInput({ media: pcmBlob });
                }
              });
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(inputAudioCtxRef.current!.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData && outputAudioCtxRef.current) {
              const ctx = outputAudioCtxRef.current;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              const buffer = await decodeAudioData(decode(audioData), ctx, 24000, 1);
              const audioSource = ctx.createBufferSource();
              audioSource.buffer = buffer;
              audioSource.connect(ctx.destination);
              audioSource.addEventListener('ended', () => sourcesRef.current.delete(audioSource));
              audioSource.start(nextStartTimeRef.current);
              nextStartTimeRef.current += buffer.duration;
              sourcesRef.current.add(audioSource);
            }

            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => s.stop());
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }

            if (message.serverContent?.inputTranscription) {
              currentInputTranscription.current += message.serverContent.inputTranscription.text;
              setLiveTranscription(prev => ({ ...prev, user: currentInputTranscription.current }));
            }
            if (message.serverContent?.outputTranscription) {
              currentOutputTranscription.current += message.serverContent.outputTranscription.text;
              setLiveTranscription(prev => ({ ...prev, model: currentOutputTranscription.current }));
            }

            if (message.serverContent?.turnComplete) {
              const userText = currentInputTranscription.current.trim();
              const modelText = currentOutputTranscription.current.trim();
              
              if (userText || modelText) {
                const newEntries: TranslationEntry[] = [];
                if (userText) newEntries.push({ id: `u-${Date.now()}`, role: 'user', text: userText, timestamp: Date.now(), language: 'fr' });
                if (modelText) newEntries.push({ id: `m-${Date.now()}`, role: 'model', text: modelText, timestamp: Date.now(), language: targetLang });
                
                setHistory(prev => [...newEntries, ...prev].slice(0, 50));
              }
              
              currentInputTranscription.current = '';
              currentOutputTranscription.current = '';
              setLiveTranscription({ user: '', model: '' });
            }
          },
          onerror: (e) => {
            console.error('Session Error:', e);
            stopSession();
          },
          onclose: () => stopSession()
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          systemInstruction,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        }
      });

      sessionRef.current = await sessionPromise;
    } catch (err) {
      console.error('Failed to start session:', err);
    }
  };

  const handleToggleSession = () => {
    if (isActive) stopSession();
    else startSession();
  };

  const currentTranslationText = liveTranscription.model || history.find(h => h.role === 'model')?.text || "";

  return (
    <div className="flex flex-col h-screen bg-[#050505] text-slate-100 font-sans selection:bg-blue-500/30 overflow-hidden">
      
      {/* Target Audience Display (Top Half) */}
      <div className={`flex-1 relative transition-all duration-700 ease-in-out border-b border-white/5 bg-gradient-to-b from-blue-900/10 to-transparent flex flex-col items-center justify-center p-8 ${isFaceToFace ? 'rotate-180' : ''}`}>
        <div className="absolute top-6 left-1/2 -translate-x-1/2 px-4 py-1 rounded-full bg-white/5 border border-white/10 backdrop-blur-md">
          <span className="text-[10px] uppercase tracking-[0.2em] font-bold text-blue-400">
            {isFaceToFace ? 'Affichage Inversé' : 'Mode Conversation'}
          </span>
        </div>
        
        <div className="max-w-4xl w-full text-center space-y-6">
          <p className={`text-4xl md:text-6xl font-black tracking-tight leading-tight transition-all duration-300 ${currentTranslationText ? 'text-white' : 'text-white/20'}`}>
            {currentTranslationText || "En attente de parole..."}
          </p>
          {isActive && !currentTranslationText && (
            <div className="flex justify-center gap-1.5 h-8 items-center">
              {[0, 1, 2].map(i => (
                <div key={i} className="w-2 h-2 bg-blue-500 rounded-full animate-bounce" style={{ animationDelay: `${i * 0.15}s` }} />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Control Center (Middle) */}
      <div className="relative h-24 bg-black/40 backdrop-blur-2xl flex items-center justify-between px-6 md:px-12 border-y border-white/5">
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full opacity-30 pointer-events-none" width={1000} height={100} />
        
        <div className="flex items-center gap-4 z-10">
          <div className="p-2.5 bg-blue-600 rounded-2xl shadow-[0_0_20px_rgba(37,99,235,0.3)]">
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
            </svg>
          </div>
          <div className="hidden sm:block">
            <h1 className="text-xl font-black tracking-tighter text-white uppercase">Linguo<span className="text-blue-500">Flow</span></h1>
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Powered by Gemini Live</p>
          </div>
        </div>

        <button
          onClick={handleToggleSession}
          className={`z-10 group relative flex items-center gap-3 px-8 py-3.5 rounded-full font-bold transition-all duration-500 overflow-hidden ${
            isActive 
              ? 'bg-red-500 text-white shadow-[0_0_40px_rgba(239,68,68,0.3)]' 
              : 'bg-white text-black hover:bg-blue-50 hover:shadow-[0_0_40px_rgba(255,255,255,0.2)]'
          }`}
        >
          <div className={`w-2.5 h-2.5 rounded-full ${isActive ? 'bg-white animate-ping' : 'bg-blue-600'}`} />
          <span className="relative z-10 uppercase tracking-wider text-sm">
            {isActive ? 'Arrêter' : 'Démarrer'}
          </span>
        </button>

        <div className="flex items-center gap-2 z-10">
          <button 
            onClick={() => setIsFaceToFace(!isFaceToFace)}
            className={`p-3 rounded-xl border transition-all ${isFaceToFace ? 'bg-blue-600 border-blue-500 text-white' : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'}`}
            title="Basculer l'affichage (Face à face)"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4" />
            </svg>
          </button>
        </div>
      </div>

      {/* User Dashboard (Bottom Half) */}
      <div className="flex-1 flex flex-col bg-gradient-to-t from-blue-900/5 to-transparent overflow-hidden">
        
        {/* Language Selection */}
        <div className="p-4 overflow-x-auto no-scrollbar border-b border-white/5">
          <div className="flex gap-2 min-w-max mx-auto justify-center">
            {SUPPORTED_LANGUAGES.map((lang) => (
              <button
                key={lang.key}
                disabled={isActive}
                onClick={() => setTargetLang(lang.key)}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl border transition-all ${
                  targetLang === lang.key 
                    ? 'bg-blue-600 border-blue-500 text-white shadow-lg' 
                    : 'bg-white/5 border-white/10 text-slate-400 hover:bg-white/10'
                } disabled:opacity-40`}
              >
                <span className="text-xl">{lang.flag}</span>
                <span className="text-xs font-bold uppercase tracking-widest">{lang.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* History / Live Transcription */}
        <div className="flex-1 overflow-y-auto p-6 md:px-12 scroll-smooth">
          <div className="max-w-4xl mx-auto space-y-6">
            
            {liveTranscription.user && (
              <div className="flex flex-col items-end animate-in fade-in slide-in-from-right-4 duration-300">
                <div className="text-[10px] font-bold text-blue-500 uppercase mb-2 tracking-widest flex items-center gap-2">
                  En train d'écouter... <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse" />
                </div>
                <div className="bg-blue-600/10 border border-blue-500/20 px-6 py-4 rounded-[2rem] rounded-tr-none text-blue-100 text-lg italic shadow-xl">
                  {liveTranscription.user}
                </div>
              </div>
            )}

            {history.length === 0 && !isActive && (
              <div className="h-full flex flex-col items-center justify-center opacity-10 py-12">
                <svg className="w-24 h-24 mb-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={0.5} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                </svg>
                <p className="text-xl font-bold uppercase tracking-[0.3em]">Prêt à traduire</p>
              </div>
            )}

            {history.map((entry) => (
              <div 
                key={entry.id} 
                className={`flex flex-col group ${entry.role === 'user' ? 'items-end' : 'items-start'} animate-in fade-in duration-500`}
              >
                <div className="flex items-center gap-2 mb-2 px-2">
                  {entry.role === 'model' && <span className="text-lg">{SUPPORTED_LANGUAGES.find(l => l.key === targetLang)?.flag}</span>}
                  <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">
                    {entry.role === 'user' ? 'Moi' : targetLang}
                  </span>
                  {entry.role === 'user' && <span className="text-lg">🇫🇷</span>}
                </div>
                <div className={`px-6 py-4 rounded-[2.5rem] text-lg md:text-xl transition-all ${
                  entry.role === 'user' 
                    ? 'bg-blue-600 text-white rounded-tr-none shadow-xl shadow-blue-900/10' 
                    : 'bg-white/5 border border-white/10 text-slate-200 rounded-tl-none'
                }`}>
                  {entry.text}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <style>{`
        .no-scrollbar::-webkit-scrollbar { display: none; }
        .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
};

export default App;
