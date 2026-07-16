// Service Worker Registration
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => console.log('Service Worker registered successfully:', reg.scope))
      .catch(err => console.log('Service Worker registration failed:', err));
  });
}

// State variables
let audioContext = null;
let analyserNode = null;
let noiseBuffer = null;
const activeOscillators = {};
const pressedKbdKeys = new Set();

// Sequencer state
let isPlaying = false;
let currentStep = 0;
let tempo = 120;
let nextNoteTime = 0.0;
let timerId = null;
const scheduleAheadTime = 0.1; // Scheduling lookahead window (seconds)
const lookahead = 25.0; // Call frequency (ms)
const visualQueue = []; // Syncing audio event time with requestAnimationFrame

const instruments = ['kick', 'snare', 'hihat'];
const steps = {
  kick: Array(16).fill(false),
  snare: Array(16).fill(false),
  hihat: Array(16).fill(false)
};

// Canvas visualizer setup
const canvas = document.getElementById('visualizer');
const canvasCtx = canvas.getContext('2d');
let standbyTime = 0;

// Initialize Audio Context and Nodes
function initializeAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioContext = new AudioContextClass();
    
    // Setup Analyser
    analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = 1024;
    analyserNode.connect(audioContext.destination);
    
    // Create Noise Buffer for drums
    const bufferSize = audioContext.sampleRate * 0.5;
    noiseBuffer = audioContext.createBuffer(1, bufferSize, audioContext.sampleRate);
    const channelData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      channelData[i] = Math.random() * 2 - 1;
    }
    
    document.getElementById('audio-status').textContent = 'RUNNING';
    document.querySelector('.pulse-dot').style.backgroundColor = '#00ffaa';
    console.log('Audio Engine initialized.');
  } catch (err) {
    console.error('Failed to initialize AudioContext:', err);
  }
}

// ----------------------------------------------------
// SYNTH ENGINE LOGIC
// ----------------------------------------------------

function noteOn(noteName, frequency) {
  if (!audioContext) initializeAudio();
  if (audioContext && audioContext.state === 'suspended') {
    audioContext.resume();
  }
  
  // Stop previous voice of same note if it exists (monophonic behavior per note slot)
  if (activeOscillators[noteName]) {
    noteOff(noteName);
  }
  
  const waveform = document.querySelector('input[name="waveform"]:checked').value;
  const attack = parseFloat(document.getElementById('adsr-attack').value);
  const decay = parseFloat(document.getElementById('adsr-decay').value);
  const sustain = parseFloat(document.getElementById('adsr-sustain').value);
  
  const now = audioContext.currentTime;
  
  const oscNode = audioContext.createOscillator();
  const gainNode = audioContext.createGain();
  
  oscNode.type = waveform;
  oscNode.frequency.setValueAtTime(frequency, now);
  
  // ADSR Envelope
  gainNode.gain.setValueAtTime(0, now);
  // Attack: Ramp up to peak amplitude (0.5 to prevent distortion with multiple notes)
  gainNode.gain.linearRampToValueAtTime(0.5, now + attack);
  // Decay: Ramp down to sustain level
  gainNode.gain.linearRampToValueAtTime(sustain * 0.5, now + attack + decay);
  
  oscNode.connect(gainNode);
  gainNode.connect(analyserNode);
  
  oscNode.start(now);
  
  activeOscillators[noteName] = {
    oscNode: oscNode,
    gainNode: gainNode,
    startTime: now
  };
  
  // UI styling
  const keyEl = document.querySelector(`.piano-key[data-note="${noteName}"]`);
  if (keyEl) keyEl.classList.add('active');
}

function noteOff(noteName) {
  const voice = activeOscillators[noteName];
  if (!voice) return;
  
  const release = parseFloat(document.getElementById('adsr-release').value);
  const now = audioContext.currentTime;
  
  const oscNode = voice.oscNode;
  const gainNode = voice.gainNode;
  
  // Release Phase
  gainNode.gain.cancelScheduledValues(now);
  gainNode.gain.setValueAtTime(gainNode.gain.value, now);
  gainNode.gain.linearRampToValueAtTime(0.0, now + release);
  
  oscNode.stop(now + release);
  
  delete activeOscillators[noteName];
  
  // UI styling
  const keyEl = document.querySelector(`.piano-key[data-note="${noteName}"]`);
  if (keyEl) keyEl.classList.remove('active');
}

// ----------------------------------------------------
// DRUM ENGINE SOUND GENERATORS
// ----------------------------------------------------

function playKickSound(time) {
  const osc = audioContext.createOscillator();
  const gain = audioContext.createGain();
  
  osc.connect(gain);
  gain.connect(analyserNode);
  
  osc.frequency.setValueAtTime(150, time);
  osc.frequency.exponentialRampToValueAtTime(0.01, time + 0.15);
  
  gain.gain.setValueAtTime(1.0, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.15);
  
  osc.start(time);
  osc.stop(time + 0.15);
}

function playSnareSound(time) {
  // Snare Noise (snap)
  const noiseSource = audioContext.createBufferSource();
  noiseSource.buffer = noiseBuffer;
  
  const noiseFilter = audioContext.createBiquadFilter();
  noiseFilter.type = 'bandpass';
  noiseFilter.frequency.setValueAtTime(1000, time);
  
  const noiseGain = audioContext.createGain();
  noiseGain.gain.setValueAtTime(0.5, time);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
  
  noiseSource.connect(noiseFilter);
  noiseFilter.connect(noiseGain);
  noiseGain.connect(analyserNode);
  
  // Snare Tone (thump)
  const osc = audioContext.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(180, time);
  
  const oscGain = audioContext.createGain();
  oscGain.gain.setValueAtTime(0.4, time);
  oscGain.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
  
  osc.connect(oscGain);
  oscGain.connect(analyserNode);
  
  noiseSource.start(time);
  noiseSource.stop(time + 0.18);
  
  osc.start(time);
  osc.stop(time + 0.1);
}

function playHihatSound(time) {
  const noiseSource = audioContext.createBufferSource();
  noiseSource.buffer = noiseBuffer;
  
  const filter = audioContext.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(7000, time);
  
  const gain = audioContext.createGain();
  gain.gain.setValueAtTime(0.25, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
  
  noiseSource.connect(filter);
  filter.connect(gain);
  gain.connect(analyserNode);
  
  noiseSource.start(time);
  noiseSource.stop(time + 0.05);
}

// ----------------------------------------------------
// SEQUENCER SCHEDULER
// ----------------------------------------------------

function nextStep() {
  const secondsPerBeat = 60.0 / tempo;
  nextNoteTime += 0.25 * secondsPerBeat; // 16th notes
  currentStep = (currentStep + 1) % 16;
}

function scheduleNote(stepNumber, time) {
  if (steps['kick'][stepNumber]) playKickSound(time);
  if (steps['snare'][stepNumber]) playSnareSound(time);
  if (steps['hihat'][stepNumber]) playHihatSound(time);
  
  // Push visual marker update to animation frame sync
  visualQueue.push({ step: stepNumber, time: time });
}

function scheduler() {
  while (nextNoteTime < audioContext.currentTime + scheduleAheadTime) {
    scheduleNote(currentStep, nextNoteTime);
    nextStep();
  }
}

function startSequencer() {
  if (!audioContext) initializeAudio();
  if (audioContext && audioContext.state === 'suspended') {
    audioContext.resume();
  }
  
  isPlaying = true;
  currentStep = 0;
  nextNoteTime = audioContext.currentTime;
  timerId = setInterval(scheduler, lookahead);
  
  document.getElementById('seq-play-btn').disabled = true;
  document.getElementById('seq-stop-btn').disabled = false;
}

function stopSequencer() {
  isPlaying = false;
  clearInterval(timerId);
  timerId = null;
  
  document.getElementById('seq-play-btn').disabled = false;
  document.getElementById('seq-stop-btn').disabled = true;
  
  // Clear visual highlights
  document.querySelectorAll('.step').forEach(step => {
    step.classList.remove('playhead');
  });
}

// ----------------------------------------------------
// UI INTERACTION & SETUP
// ----------------------------------------------------

// Setup Keyboard Listeners
const pianoKeys = document.querySelectorAll('.piano-key');
pianoKeys.forEach(key => {
  // Touch / Mouse Triggering
  key.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    key.releasePointerCapture(e.pointerId); // Fix touch scroll locks
    const note = key.dataset.note;
    const freq = parseFloat(key.dataset.freq);
    noteOn(note, freq);
  });
  
  const endTrigger = (e) => {
    e.preventDefault();
    const note = key.dataset.note;
    noteOff(note);
  };
  
  key.addEventListener('pointerup', endTrigger);
  key.addEventListener('pointerleave', endTrigger);
});

// Map physical QWERTY keys to virtual synth keys
const keyMapping = {
  'a': 'C4',
  'w': 'C#4',
  's': 'D4',
  'e': 'D#4',
  'd': 'E4',
  'f': 'F4',
  't': 'F#4',
  'g': 'G4',
  'y': 'G#4',
  'h': 'A4',
  'u': 'A#4',
  'j': 'B4',
  'k': 'C5',
  'o': 'C#5',
  'l': 'D5',
  'p': 'D#5',
  ';': 'E5'
};

window.addEventListener('keydown', (e) => {
  // Prevent default scroll behavior for space (play/stop)
  if (e.key === ' ') {
    e.preventDefault();
    if (isPlaying) stopSequencer();
    else startSequencer();
    return;
  }
  
  const key = e.key.toLowerCase();
  if (keyMapping[key] && !pressedKbdKeys.has(key)) {
    pressedKbdKeys.add(key);
    const note = keyMapping[key];
    const keyEl = document.querySelector(`.piano-key[data-note="${note}"]`);
    if (keyEl) {
      const freq = parseFloat(keyEl.dataset.freq);
      noteOn(note, freq);
    }
  }
});

window.addEventListener('keyup', (e) => {
  const key = e.key.toLowerCase();
  if (keyMapping[key]) {
    pressedKbdKeys.delete(key);
    const note = keyMapping[key];
    noteOff(note);
  }
});

// Initialize steps grid
instruments.forEach(inst => {
  const container = document.querySelector(`.steps-container[data-instrument="${inst}"]`);
  for (let i = 0; i < 16; i++) {
    const step = document.createElement('div');
    step.classList.add('step');
    if (i % 4 === 0) {
      step.classList.add('beat-accent');
    }
    step.dataset.index = i;
    
    // pointerdown listener to toggle state
    step.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      steps[inst][i] = !steps[inst][i];
      step.classList.toggle('active', steps[inst][i]);
      if (!audioContext) initializeAudio();
    });
    
    container.appendChild(step);
  }
});

// Populating Default Beat (Four on the Floor style)
const defaultBeat = {
  kick: [0, 4, 8, 12],
  snare: [4, 12],
  hihat: [2, 6, 10, 14]
};

function loadDefaultBeat() {
  instruments.forEach(inst => {
    const indices = defaultBeat[inst];
    indices.forEach(idx => {
      steps[inst][idx] = true;
      const stepEl = document.querySelector(`.steps-container[data-instrument="${inst}"] .step[data-index="${idx}"]`);
      if (stepEl) {
        stepEl.classList.add('active');
      }
    });
  });
}

loadDefaultBeat();

// Sequencer Controls Listeners
document.getElementById('seq-play-btn').addEventListener('click', startSequencer);
document.getElementById('seq-stop-btn').addEventListener('click', stopSequencer);
document.getElementById('seq-clear-btn').addEventListener('click', () => {
  instruments.forEach(inst => {
    steps[inst].fill(false);
    document.querySelectorAll(`.steps-container[data-instrument="${inst}"] .step`).forEach(step => {
      step.classList.remove('active');
    });
  });
});

// BPM Slider
const bpmSlider = document.getElementById('bpm-slider');
const bpmVal = document.getElementById('bpm-val');
bpmSlider.addEventListener('input', (e) => {
  tempo = parseInt(e.target.value);
  bpmVal.textContent = tempo;
});

// ADSR Numerical Display Updates
const adsrAttack = document.getElementById('adsr-attack');
const adsrDecay = document.getElementById('adsr-decay');
const adsrSustain = document.getElementById('adsr-sustain');
const adsrRelease = document.getElementById('adsr-release');

adsrAttack.addEventListener('input', (e) => document.getElementById('val-attack').textContent = `${e.target.value}s`);
adsrDecay.addEventListener('input', (e) => document.getElementById('val-decay').textContent = `${e.target.value}s`);
adsrSustain.addEventListener('input', (e) => document.getElementById('val-sustain').textContent = e.target.value);
adsrRelease.addEventListener('input', (e) => document.getElementById('val-release').textContent = `${e.target.value}s`);

// ----------------------------------------------------
// OSCILLOSCOPE CANVAS VISUALIZER
// ----------------------------------------------------

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * window.devicePixelRatio;
  canvas.height = 120 * window.devicePixelRatio;
  canvasCtx.scale(window.devicePixelRatio, window.devicePixelRatio);
}

window.addEventListener('resize', resizeCanvas);
resizeCanvas();

function drawStandbyWave() {
  const width = canvas.width / window.devicePixelRatio;
  const height = 120;
  
  canvasCtx.fillStyle = '#070312';
  canvasCtx.fillRect(0, 0, width, height);
  
  // Subtly draw glowing coordinate grid lines
  canvasCtx.strokeStyle = 'rgba(255, 255, 255, 0.02)';
  canvasCtx.lineWidth = 1;
  canvasCtx.beginPath();
  for (let y = 20; y < height; y += 20) {
    canvasCtx.moveTo(0, y);
    canvasCtx.lineTo(width, y);
  }
  for (let x = 20; x < width; x += 20) {
    canvasCtx.moveTo(x, 0);
    canvasCtx.lineTo(x, height);
  }
  canvasCtx.stroke();
  
  // Sine animation
  canvasCtx.lineWidth = 2.5;
  const gradient = canvasCtx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, 'rgba(255, 0, 127, 0.3)');
  gradient.addColorStop(0.5, 'rgba(130, 0, 255, 0.3)');
  gradient.addColorStop(1, 'rgba(0, 240, 255, 0.3)');
  
  canvasCtx.strokeStyle = gradient;
  canvasCtx.beginPath();
  
  standbyTime += 0.04;
  for (let x = 0; x < width; x++) {
    const angle = (x / width) * Math.PI * 4 + standbyTime;
    const y = height / 2 + Math.sin(angle) * 8;
    if (x === 0) {
      canvasCtx.moveTo(x, y);
    } else {
      canvasCtx.lineTo(x, y);
    }
  }
  canvasCtx.stroke();
}

function drawVisualizer() {
  requestAnimationFrame(drawVisualizer);
  
  if (!analyserNode) {
    drawStandbyWave();
    return;
  }
  
  const bufferLength = analyserNode.frequencyBinCount;
  const dataArray = new Uint8Array(bufferLength);
  analyserNode.getByteTimeDomainData(dataArray);
  
  const width = canvas.width / window.devicePixelRatio;
  const height = 120;
  
  canvasCtx.fillStyle = '#070312';
  canvasCtx.fillRect(0, 0, width, height);
  
  // Draw coordinate grid lines
  canvasCtx.strokeStyle = 'rgba(255, 255, 255, 0.02)';
  canvasCtx.lineWidth = 1;
  canvasCtx.beginPath();
  for (let y = 20; y < height; y += 20) {
    canvasCtx.moveTo(0, y);
    canvasCtx.lineTo(width, y);
  }
  for (let x = 20; x < width; x += 20) {
    canvasCtx.moveTo(x, 0);
    canvasCtx.lineTo(x, height);
  }
  canvasCtx.stroke();
  
  // Draw Oscilloscope Line
  canvasCtx.lineWidth = 3;
  
  const gradient = canvasCtx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, '#ff007f');
  gradient.addColorStop(0.5, '#8200ff');
  gradient.addColorStop(1, '#00f0ff');
  
  canvasCtx.strokeStyle = gradient;
  canvasCtx.shadowBlur = 12;
  canvasCtx.shadowColor = '#8200ff';
  
  canvasCtx.beginPath();
  
  const sliceWidth = width / bufferLength;
  let x = 0;
  
  for (let i = 0; i < bufferLength; i++) {
    const v = dataArray[i] / 128.0; // range 0 to 2
    const y = (v * height) / 2;
    
    if (i === 0) {
      canvasCtx.moveTo(x, y);
    } else {
      canvasCtx.lineTo(x, y);
    }
    
    x += sliceWidth;
  }
  
  canvasCtx.lineTo(width, height / 2);
  canvasCtx.stroke();
  
  canvasCtx.shadowBlur = 0; // Reset shadow for performance
}

// Start Visualizer Loop
drawVisualizer();

// ----------------------------------------------------
// PLAYHEAD ANIMATION SYNC
// ----------------------------------------------------

function animatePlayhead() {
  requestAnimationFrame(animatePlayhead);
  
  if (!audioContext) return;
  
  const currentTime = audioContext.currentTime;
  
  while (visualQueue.length > 0 && visualQueue[0].time <= currentTime) {
    const currentPlayheadStep = visualQueue.shift().step;
    
    // Update playhead styling across instruments
    instruments.forEach(inst => {
      const allSteps = document.querySelectorAll(`.steps-container[data-instrument="${inst}"] .step`);
      allSteps.forEach((step, idx) => {
        if (idx === currentPlayheadStep) {
          step.classList.add('playhead');
        } else {
          step.classList.remove('playhead');
        }
      });
    });
  }
}

animatePlayhead();

// ----------------------------------------------------
// PWA FORCE RELOAD & CACHE CLEAR
// ----------------------------------------------------

document.getElementById('clear-cache-btn').addEventListener('click', async () => {
  const icon = document.querySelector('#clear-cache-btn i');
  icon.classList.add('fa-spin');
  
  try {
    // Unregister SWs
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      for (const registration of registrations) {
        await registration.unregister();
      }
    }
    
    // Wipe Cache
    if ('caches' in window) {
      const cacheNames = await caches.keys();
      for (const name of cacheNames) {
        await caches.delete(name);
      }
    }
    
    // Force reload bypassing server caches
    window.location.reload(true);
  } catch (err) {
    console.error('Failed clearing Cache:', err);
    window.location.reload(true);
  }
});

// ----------------------------------------------------
// PWA INSTALL BANNER
// ----------------------------------------------------
let deferredPrompt;
const installBtn = document.getElementById('install-btn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installBtn.classList.remove('install-hidden');
});

installBtn.addEventListener('click', () => {
  if (!deferredPrompt) return;
  
  installBtn.classList.add('install-hidden');
  deferredPrompt.prompt();
  
  deferredPrompt.userChoice.then((choiceResult) => {
    if (choiceResult.outcome === 'accepted') {
      console.log('PWA installation accepted');
    } else {
      console.log('PWA installation dismissed');
    }
    deferredPrompt = null;
  });
});
