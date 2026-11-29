const recordBtn = document.getElementById('recordBtn');
const stopBtn = document.getElementById('stopBtn');
const statusEl = document.getElementById('status');
const timerEl = document.getElementById('timer');
const transcriptEl = document.getElementById('transcript');
const resultCard = document.getElementById('resultCard');
const summaryEl = document.getElementById('summary');
const recordingsList = document.getElementById('recordingsList');
const waveformCanvas = document.getElementById('waveform');
const waveformCtx = waveformCanvas ? waveformCanvas.getContext('2d') : null;
let audioContext = null;
let analyserNode = null;
let waveformBuffer = null;
let waveformRaf = null;
let visualStream = null;
let deepgramSocket = null;

const downloadAudioBtn = document.getElementById('downloadAudioBtn');
const downloadTranscriptBtn = document.getElementById('downloadTranscriptBtn');
const downloadSummaryBtn = document.getElementById('downloadSummaryBtn');

const settingsBtn = document.getElementById('settingsBtn');
const settingsDialog = document.getElementById('settingsDialog');
const apiKeyInput = document.getElementById('apiKeyInput');
const modelInput = document.getElementById('modelInput');
const endpointInput = document.getElementById('endpointInput');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');

let mediaRecorder = null;
let audioChunks = [];
let recognition = null;
let finalTranscript = '';
let interimTranscript = '';
let timerInterval = null;
let startTime = null;
let currentAudioBlob = null;
let currentSummary = '';

const DB_NAME = 'voiceRecorderDB';
const STORE = 'recordings';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveRecording(blob, transcript, summary) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.add({ createdAt: new Date().toISOString(), audioBlob: blob, transcript, summary });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllRecordings() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function deleteRecording(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const deepgramKeyInput = document.getElementById('deepgramKeyInput');
const assemblyaiKeyInput = document.getElementById('assemblyaiKeyInput');

const CFG = window.APP_CONFIG || {};
function loadSettings() {
  if (apiKeyInput) apiKeyInput.value = localStorage.getItem('nvidiaApiKey') || (CFG.nvidiaApiKey || '');
  if (modelInput) modelInput.value = localStorage.getItem('nvidiaModel') || (CFG.nvidiaModel || 'meta/llama-3.1-8b-instruct');
  if (endpointInput) endpointInput.value = localStorage.getItem('nvidiaEndpoint') || (CFG.nvidiaEndpoint || 'https://integrate.api.nvidia.com/v1/chat/completions');
  if (deepgramKeyInput) deepgramKeyInput.value = localStorage.getItem('deepgramApiKey') || (CFG.deepgramApiKey || '');
  if (assemblyaiKeyInput) assemblyaiKeyInput.value = localStorage.getItem('assemblyaiApiKey') || (CFG.assemblyaiApiKey || '');
}
function saveSettings() {
  if (apiKeyInput) localStorage.setItem('nvidiaApiKey', apiKeyInput.value.trim());
  if (modelInput) localStorage.setItem('nvidiaModel', modelInput.value.trim() || 'meta/llama-3.1-8b-instruct');
  if (endpointInput) localStorage.setItem('nvidiaEndpoint', endpointInput.value.trim() || 'https://integrate.api.nvidia.com/v1/chat/completions');
  if (deepgramKeyInput) localStorage.setItem('deepgramApiKey', deepgramKeyInput.value.trim());
  if (assemblyaiKeyInput) localStorage.setItem('assemblyaiApiKey', assemblyaiKeyInput.value.trim());
}

function formatTime(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
}

function startTimer() {
  startTime = Date.now();
  timerInterval = setInterval(() => {
    timerEl.textContent = formatTime(Date.now() - startTime);
  }, 250);
}

function stopTimer() {
  clearInterval(timerInterval);
  timerInterval = null;
}

async function simpleSummary(text) {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 10);
  if (sentences.length === 0) return 'No transcript captured.';
  const picks = sentences.slice(0, Math.min(3, sentences.length));
  return 'Summary (auto):\n- ' + picks.join('\n- ');
}

async function aiSummary(text) {
  const apiKey = localStorage.getItem('nvidiaApiKey');
  const model = localStorage.getItem('nvidiaModel') || 'meta/llama-3.1-8b-instruct';
  const endpoint = localStorage.getItem('nvidiaEndpoint') || 'https://integrate.api.nvidia.com/v1/chat/completions';
  if (!apiKey) return simpleSummary(text);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'You are a helpful assistant that summarizes spoken transcripts concisely with bullet points.' },
          { role: 'user', content: 'Summarize this transcript:\n\n' + text }
        ],
        temperature: 0.2,
        max_tokens: 512
      })
    });
    if (!res.ok) throw new Error('API error ' + res.status);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    return content || simpleSummary(text);
  } catch (err) {
    console.warn('AI summary failed, using simple summary:', err);
    return simpleSummary(text);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  downloadBlob(blob, filename);
}

async function renderRecordings() {
  const recs = await getAllRecordings();
  recordingsList.innerHTML = '';
  if (recs.length === 0) {
    recordingsList.innerHTML = '<div class="status">No saved recordings yet.</div>';
    return;
  }
  recs.slice().reverse().forEach(rec => {
    const item = document.createElement('div');
    item.className = 'recordingItem';
    const url = URL.createObjectURL(rec.audioBlob);
    item.innerHTML = `
      <div><strong>${new Date(rec.createdAt).toLocaleString()}</strong></div>
      <audio controls src="${url}"></audio>
      <div class="recordingActions">
        <button data-action="audio" data-id="${rec.id}">Download Audio</button>
        <button data-action="transcript" data-id="${rec.id}">Download Transcript</button>
        <button data-action="summary" data-id="${rec.id}">Download Summary</button>
        <button data-action="delete" data-id="${rec.id}" class="danger">Delete</button>
      </div>
    `;
    recordingsList.appendChild(item);
  });

  recordingsList.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      const recs = await getAllRecordings();
      const rec = recs.find(r => r.id === id);
      if (!rec) return;
      const action = btn.dataset.action;
      if (action === 'audio') downloadBlob(rec.audioBlob, `recording-${id}.webm`);
      else if (action === 'transcript') downloadText(rec.transcript || '', `transcript-${id}.txt`);
      else if (action === 'summary') downloadText(rec.summary || '', `summary-${id}.txt`);
      else if (action === 'delete') {
        await deleteRecording(id);
        await renderRecordings();
      }
    });
  });
}

function setupWaveform(stream) {
  if (!waveformCtx || !waveformCanvas || !stream) return;
  if (!audioContext) audioContext = new (window.AudioContext || window.webkitAudioContext)();
  if (analyserNode) { try { analyserNode.disconnect(); } catch {} }
  const source = audioContext.createMediaStreamSource(stream);
  analyserNode = audioContext.createAnalyser();
  analyserNode.fftSize = 2048;
  source.connect(analyserNode);
  waveformBuffer = new Uint8Array(analyserNode.frequencyBinCount);
  if (waveformRaf) cancelAnimationFrame(waveformRaf);
  const draw = () => {
    waveformRaf = requestAnimationFrame(draw);
    analyserNode.getByteTimeDomainData(waveformBuffer);
    waveformCtx.fillStyle = '#0b1220';
    waveformCtx.fillRect(0, 0, waveformCanvas.width, waveformCanvas.height);
    waveformCtx.lineWidth = 2;
    waveformCtx.strokeStyle = '#2563eb';
    waveformCtx.beginPath();
    const sliceWidth = waveformCanvas.width / waveformBuffer.length;
    let x = 0;
    for (let i = 0; i < waveformBuffer.length; i++) {
      const v = waveformBuffer[i] / 128.0;
      const y = v * waveformCanvas.height / 2;
      if (i === 0) waveformCtx.moveTo(x, y);
      else waveformCtx.lineTo(x, y);
      x += sliceWidth;
    }
    waveformCtx.lineTo(waveformCanvas.width, waveformCanvas.height / 2);
    waveformCtx.stroke();
  };
  draw();
}

function stopWaveform() {
  if (waveformRaf) { cancelAnimationFrame(waveformRaf); waveformRaf = null; }
  if (visualStream) { visualStream.getTracks().forEach(t => t.stop()); visualStream = null; }
  if (waveformCtx && waveformCanvas) {
    waveformCtx.fillStyle = '#0b1220';
    waveformCtx.fillRect(0, 0, waveformCanvas.width, waveformCanvas.height);
  }
}

async function finishRecording() {
  stopWaveform();
  stopTimer();
  statusEl.textContent = 'Processing…';

  // Optional: diarization (speaker labels) if audio + key
  if (currentAudioBlob && localStorage.getItem('assemblyaiApiKey')) {
    statusEl.textContent = 'Transcribing with speaker labels (AssemblyAI)…';
    const aa = await assemblyaiTranscribe(currentAudioBlob);
    if (aa) {
      finalTranscript = aa;
      transcriptEl.textContent = aa;
      window.__transcript = aa;
    }
  } else if (currentAudioBlob && localStorage.getItem('deepgramApiKey')) {
    statusEl.textContent = 'Transcribing with speaker labels (Deepgram)…';
    const dg = await deepgramTranscribe(currentAudioBlob);
    if (dg) {
      finalTranscript = dg;
      transcriptEl.textContent = dg;
      window.__transcript = dg;
    }
  }
  if (!finalTranscript.trim()) {
    finalTranscript = currentAudioBlob && !localStorage.getItem('deepgramApiKey')
      ? 'No transcript. Add a Deepgram API key in Settings, or uncheck "Record audio file" for live transcript.'
      : 'No transcript captured.';
    transcriptEl.textContent = finalTranscript;
  }

  const summary = await aiSummary(finalTranscript.trim());
  currentSummary = summary;
  summaryEl.textContent = summary;
  resultCard.hidden = false;
  downloadAudioBtn.disabled = !currentAudioBlob;
  downloadTranscriptBtn.disabled = false;
  downloadSummaryBtn.disabled = false;
  if (currentAudioBlob) {
    try {
      await saveRecording(currentAudioBlob, finalTranscript.trim(), summary);
      await renderRecordings();
    } catch (e) {
      console.error('Save failed', e);
    }
  }
  statusEl.textContent = 'Done';
}

async function assemblyaiTranscribe(blob) {
  const key = localStorage.getItem('assemblyaiApiKey');
  if (!key || !blob) return null;
  try {
    const upRes = await fetch('https://api.assemblyai.com/v2/upload', {
      method: 'POST',
      headers: { 'authorization': key },
      body: blob
    });
    if (!upRes.ok) throw new Error('upload ' + upRes.status);
    const { upload_url } = await upRes.json();
    const trRes = await fetch('https://api.assemblyai.com/v2/transcript', {
      method: 'POST',
      headers: { 'authorization': key, 'content-type': 'application/json' },
      body: JSON.stringify({ audio_url: upload_url, speaker_labels: true })
    });
    if (!trRes.ok) throw new Error('transcript ' + trRes.status);
    const { id } = await trRes.json();
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 3000));
      const stRes = await fetch('https://api.assemblyai.com/v2/transcript/' + id, {
        headers: { 'authorization': key }
      });
      const data = await stRes.json();
      if (data.status === 'completed') {
        const utterances = data.utterances || [];
        if (utterances.length) {
          return utterances.map(u => `Speaker ${u.speaker}: ${u.text}`).join('\\n');
        }
        return data.text || null;
      }
      if (data.status === 'error') throw new Error(data.error || 'failed');
    }
    throw new Error('timeout');
  } catch (e) {
    console.warn('AssemblyAI failed', e);
    return null;
  }
}

async function deepgramTranscribe(blob) {
  const key = localStorage.getItem('deepgramApiKey');
  if (!key || !blob) return null;
  try {
    const res = await fetch('https://api.deepgram.com/v1/listen?diarize=true&smart_format=true&punctuate=true', {
      method: 'POST',
      headers: {
        'Authorization': 'Token ' + key,
        'Content-Type': blob.type || 'audio/webm'
      },
      body: blob
    });
    if (!res.ok) throw new Error('Deepgram ' + res.status);
    const data = await res.json();
    const utterances = data?.results?.utterances;
    if (Array.isArray(utterances) && utterances.length) {
      return utterances.map(u => `Speaker ${ (u.speaker ?? 0) + 1 }: ${u.transcript}`).join('\\n');
    }
    const alt = data?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
    return alt || null;
  } catch (e) {
    console.warn('Deepgram failed', e);
    return null;
  }
}

async function startRecording() {
  const recordAudio = document.getElementById('recordAudioChk').checked;
  const dgKey = localStorage.getItem('deepgramApiKey');
  currentAudioBlob = null;
  audioChunks = [];
  mediaRecorder = null;
  interimTranscript = '';
  finalTranscript = '';
  try {
    // Prefer Deepgram live streaming (audio + transcript together, same mic stream)
    if (dgKey) {
      visualStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setupWaveform(visualStream);

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
      mediaRecorder = new MediaRecorder(visualStream, mimeType ? { mimeType } : undefined);
      mediaRecorder.ondataavailable = e => {
        if (e.data.size > 0) {
          audioChunks.push(e.data);
          if (deepgramSocket && deepgramSocket.readyState === WebSocket.OPEN) {
            deepgramSocket.send(e.data);
          }
        }
      };
      mediaRecorder.onstop = async () => {
        currentAudioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        visualStream.getTracks().forEach(t => t.stop());
        await finishRecording();
      };

      // Deepgram live WebSocket
      const dgUrl = 'wss://api.deepgram.com/v1/listen?diarize=true&smart_format=true&punctuate=true&interim_results=true&token=' + encodeURIComponent(dgKey);
      deepgramSocket = new WebSocket(dgUrl);
      deepgramSocket.onopen = () => {
        mediaRecorder.start(250);
        statusEl.textContent = 'Recording… Live transcription active';
      };
      deepgramSocket.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          const alt = data.channel?.alternatives?.[0];
          const transcript = alt?.transcript;
          if (transcript) {
            if (data.is_final) {
              const words = alt.words || [];
              if (words.length && words[0].speaker !== undefined) {
                let cur = null;
                let line = '';
                const lines = [];
                for (const w of words) {
                  if (w.speaker !== cur) {
                    if (line) lines.push(`Speaker ${cur + 1}: ${line.trim()}`);
                    cur = w.speaker;
                    line = w.punctuated_word || w.word || '';
                  } else {
                    line += ' ' + (w.punctuated_word || w.word || '');
                  }
                }
                if (line) lines.push(`Speaker ${cur + 1}: ${line.trim()}`);
                finalTranscript += lines.join('\\n') + '\\n';
              } else {
                finalTranscript += transcript + ' ';
              }
            } else {
              interimTranscript = transcript;
            }
            const txt = (finalTranscript + (interimTranscript ? '\\n' + interimTranscript : '')).trim();
            transcriptEl.textContent = txt;
            window.__transcript = txt;
            statusEl.textContent = 'Recording… Heard: ' + (interimTranscript || finalTranscript.slice(-60)).trim();
          }
        } catch (e) {
          console.warn('Deepgram parse error', e);
        }
      };
      deepgramSocket.onerror = () => { statusEl.textContent = 'Deepgram connection error'; };
      deepgramSocket.onclose = () => { /* handled by mediaRecorder.onstop */ };

    } else {
      // Fallback: Web Speech API + optional audio (may conflict on mobile)
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        statusEl.textContent = 'Recording… (speech recognition not supported)';
      } else {
        recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;
        recognition.lang = 'en-US';
        recognition.onstart = () => { statusEl.textContent = 'Recording… Listening for speech'; };
        recognition.onresult = e => {
          interimTranscript = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const t = e.results[i][0].transcript;
            if (e.results[i].isFinal) finalTranscript += t + ' ';
            else interimTranscript += t;
          }
          const txt = (finalTranscript + interimTranscript).trim();
          transcriptEl.textContent = txt;
          window.__transcript = txt;
          statusEl.textContent = 'Recording… Heard: ' + (interimTranscript || finalTranscript.slice(-40)).trim();
        };
        recognition.onerror = e => {
          window.__speechError = e.error;
          statusEl.textContent = e.error === 'no-speech' ? 'Listening… (no speech detected yet)' : 'Speech error: ' + e.error;
        };
        recognition.onend = () => {
          if (mediaRecorder && mediaRecorder.state === 'recording') {
            try { recognition.start(); } catch {}
          }
        };
        recognition.start();
        window.__recognition = recognition;
        window.__transcript = '';
      }

      if (recordAudio) {
        try {
          visualStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          setupWaveform(visualStream);
          const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
          mediaRecorder = new MediaRecorder(visualStream, mimeType ? { mimeType } : undefined);
          mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
          mediaRecorder.onstop = async () => {
            currentAudioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
            await finishRecording();
          };
          mediaRecorder.start();
        } catch (e) {
          console.warn('Audio recording failed:', e);
        }
      }
    }

    recordBtn.disabled = true;
    stopBtn.disabled = false;
    statusEl.textContent = 'Recording…';
    startTimer();
    transcriptEl.textContent = '';
    finalTranscript = '';
    interimTranscript = '';
    resultCard.hidden = true;
  } catch (err) {
    console.error(err);
    statusEl.textContent = 'Microphone access denied or unavailable.';
  }
}

function stopRecording() {
  if (recognition) {
    try { recognition.stop(); } catch {}
    recognition = null;
  }
  if (deepgramSocket) {
    try { deepgramSocket.send(JSON.stringify({ type: 'CloseStream' })); } catch {}
    try { deepgramSocket.close(); } catch {}
    deepgramSocket = null;
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  } else {
    if (visualStream) { visualStream.getTracks().forEach(t => t.stop()); visualStream = null; }
    stopWaveform();
    finishRecording();
  }
  recordBtn.disabled = false;
  stopBtn.disabled = true;
}

recordBtn.addEventListener('click', startRecording);
stopBtn.addEventListener('click', stopRecording);

downloadAudioBtn.addEventListener('click', () => {
  if (currentAudioBlob) downloadBlob(currentAudioBlob, 'recording.webm');
});
downloadTranscriptBtn.addEventListener('click', () => {
  downloadText(finalTranscript.trim(), 'transcript.txt');
});
downloadSummaryBtn.addEventListener('click', () => {
  downloadText(currentSummary || '', 'summary.txt');
});

const settingsPanel = document.getElementById('settingsPanel');
const closeSettingsBtn = document.getElementById('closeSettingsBtn');

settingsBtn.addEventListener('click', () => {
  loadSettings();
  settingsPanel.hidden = !settingsPanel.hidden;
  if (!settingsPanel.hidden) settingsPanel.scrollIntoView({ behavior: 'smooth' });
});
if (closeSettingsBtn) closeSettingsBtn.addEventListener('click', () => {
  settingsPanel.hidden = true;
});
saveSettingsBtn.addEventListener('click', (e) => {
  e.preventDefault();
  saveSettings();
  settingsPanel.hidden = true;
});

// PWA install
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(console.warn);
}

try { loadSettings(); renderRecordings(); } catch (e) { statusEl.textContent = 'Init error: ' + e.message; console.error(e); }
window.__appLoaded = true;
window.startRecording = startRecording;
window.stopRecording = stopRecording;
