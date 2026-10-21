/**
 * 온라인 헤드 사커 클라이언트 (HTML5 Canvas + 순수 JavaScript)
 * - 1vs1 / 2vs2 / 3vs3 모드 및 대형 경기장(1920x1080) 지원
 * - 서버 권위(Server-authoritative) 상태 수신
 * - 내 캐릭터 클라이언트 측 예측(Client-side prediction) 및 서버 화해(Reconciliation)
 * - 다른 플레이어 및 공 위치 보간(Interpolation) 렌더링
 * - Web Audio API 기반 프로시저럴 사운드 합성 (킥, 헤딩, 골, 휘슬)
 * - 100% Canvas 도형 렌더링 (이미지 에셋 없음)
 */

const socket = io();

// ==================== 물리 및 확장된 경기장 상수 (서버와 동일) ====================
const DT = 1 / 60;
const FIELD = {
  WIDTH: 1920,
  HEIGHT: 1080,
  GROUND_Y: 930,
  CEILING_Y: 50,
  GOAL_WIDTH: 125,
  GOAL_HEIGHT: 290,
  GOAL_TOP_Y: 640,
  CROSSBAR_R: 12
};

const PLAYER_CFG = {
  HEAD_R: 34,
  SPEED: 460,
  JUMP_VY: -780,
  GRAVITY: 1850,
  KICK_DURATION: 0.28,
  KICK_COOLDOWN: 0.26,
  FOOT_R: 18,
  FOOT_DIST: 52,
  SKILL_COOLDOWN: 10.0,
  DASH_DURATION: 0.24,
  DASH_SPEED: 1320,
  FIRE_BUFF_TIME: 5.0,
  GIANT_DURATION: 2.0,
  GIANT_SCALE: 2.0
};

const SKILL_META = {
  dash: { icon: '⚡', name: '대시', color: '#facc15' },
  fire: { icon: '🔥', name: '파이어샷', color: '#f97316' },
  freeze: { icon: '❄️', name: '빙결', color: '#38bdf8' },
  giant: { icon: '🗿', name: '거대화', color: '#a855f7' }
};

const EMOTE_LIST = ['😂', '✌️', '😢', '😝'];
const EMOTE_DURATION = 2.2;

// 경기장 테마별 물리 계수 (서버와 동일하게 유지하여 예측 정확도 확보)
const THEMES = {
  grass: { playerAccel: 1.0, playerGravityMul: 1.0, jumpMul: 1.0 },
  ice: { playerAccel: 0.065, playerGravityMul: 1.0, jumpMul: 1.0 },
  space: { playerAccel: 0.35, playerGravityMul: 0.58, jumpMul: 0.88 }
};

const BALL_CFG = {
  R: 28
};

// ==================== 재접속 토큰 관리 ====================
let playerToken = sessionStorage.getItem('hs_player_token');
if (!playerToken) {
  playerToken = 'pt_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
  sessionStorage.setItem('hs_player_token', playerToken);
}

// ==================== Web Audio API 사운드 합성기 ====================
class SoundFX {
  constructor() {
    this.ctx = null;
  }

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  // 상대 머리를 밟아 스턴시켰을 때 통통 튀는 코믹 효과음
  playStomp() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.12);
    osc.frequency.exponentialRampToValueAtTime(290, now + 0.22);

    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.24);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }

  // 대시(Dash) 발동 효과음
  playDash() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(150, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.18);

    gain.gain.setValueAtTime(0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  // 파이어 샷(Fire Shot) 충전 및 화염 슛 효과음
  playFire() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.32);

    gain.gain.setValueAtTime(0.36, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.34);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  // 아이스 빙결(Freeze) 효과음
  playFreeze() {
    this.init();
    if (!this.ctx) return;
    const freqs = [880, 1174.66, 1567.98];
    freqs.forEach((f, idx) => {
      const now = this.ctx.currentTime + idx * 0.04;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now);

      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.008, now + 0.24);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.25);
    });
  }

  // 거대화(Giant) 발동 효과음 (웅장하게 커지는 사운드)
  playGiant() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(85, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.28);

    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.32);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  // 감정표현(Emote) 말풍선 팝업 효과음
  playEmote() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.09);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.008, now + 0.11);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  // 아이템 박스 획득 효과음
  playItem() {
    this.init();
    if (!this.ctx) return;
    const notes = [587.33, 783.99, 1174.66]; // D5, G5, D6
    notes.forEach((f, idx) => {
      const now = this.ctx.currentTime + idx * 0.06;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now);

      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.008, now + 0.25);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.26);
    });
  }

  // 헛발질/킥 스윙 바람 소리 (공에 안 닿아도 스페이스바 누를 때 즉시 재생)
  playSwing() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.17);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  // 강슛(킥) 효과음
  playKick() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);

    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.15);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  // 헤딩 및 포스트 통통 튀는 효과음
  playHead() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(310, now);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.09);

    gain.gain.setValueAtTime(0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  // 잔디 바닥 바운스 효과음
  playBounce() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.06);

    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.07);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  // 심판 휘슬 효과음
  playWhistle() {
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(2750, now);

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(42, now);
    lfoGain.gain.setValueAtTime(140, now);

    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);

    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.03);
    gain.gain.setValueAtTime(0.28, now + 0.32);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    lfo.start(now);
    osc.stop(now + 0.45);
    lfo.stop(now + 0.45);
  }

  // 골 득점 팡파레 효과음
  playGoal() {
    this.init();
    if (!this.ctx) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const now = this.ctx.currentTime + idx * 0.09;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.008, now + 0.45);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.46);
    });
  }
}

const sfx = new SoundFX();

// ==================== DOM 요소 참조 ====================
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const hud = document.getElementById('hud');
const hudTeamAName = document.getElementById('hudTeamAName');
const hudTeamBName = document.getElementById('hudTeamBName');
const hudScoreA = document.getElementById('hudScoreA');
const hudScoreB = document.getElementById('hudScoreB');
const hudTimer = document.getElementById('hudTimer');
const hudSubStatus = document.getElementById('hudSubStatus');

const homeOverlay = document.getElementById('homeOverlay');
const lobbyOverlay = document.getElementById('lobbyOverlay');
const resultOverlay = document.getElementById('resultOverlay');
const mobileControls = document.getElementById('mobileControls');

const nicknameInput = document.getElementById('nicknameInput');
const roomCodeInput = document.getElementById('roomCodeInput');
const createRoomBtn = document.getElementById('createRoomBtn');
const joinRoomBtn = document.getElementById('joinRoomBtn');
const homeError = document.getElementById('homeError');

const lobbyRoomCode = document.getElementById('lobbyRoomCode');
const copyCodeBtn = document.getElementById('copyCodeBtn');
const teamSizeSelect = document.getElementById('teamSizeSelect');
const durationSelect = document.getElementById('durationSelect');
const themeSelect = document.getElementById('themeSelect');
const weatherSelect = document.getElementById('weatherSelect');
const itemsCheckbox = document.getElementById('itemsCheckbox');
const fillBotsCheckbox = document.getElementById('fillBotsCheckbox');
const teamANameInput = document.getElementById('teamANameInput');
const teamBNameInput = document.getElementById('teamBNameInput');
const teamASlots = document.getElementById('teamASlots');
const teamBSlots = document.getElementById('teamBSlots');
const readyBtn = document.getElementById('readyBtn');

const resultTitle = document.getElementById('resultTitle');
const resultScoreText = document.getElementById('resultScoreText');
const backToLobbyBtn = document.getElementById('backToLobbyBtn');

// ==================== 클라이언트 게임 상태 ====================
let mySlotIndex = -1;
let currentRoomCode = null;
let lobbyData = null;
let latestServerState = null;

// 클라이언트 측 예측(Client-side prediction)을 위한 내 캐릭터 상태 및 미확인 입력 큐
let localPredictedPlayer = null;
let inputSeq = 0;
const pendingInputs = [];

// 원격 엔티티 및 공의 보간(Interpolation)을 위한 렌더 좌표 저장소
const renderEntities = new Map();
let renderBall = { x: FIELD.WIDTH / 2, y: 380, angle: 0 };

// 시각 이펙트(타격 파티클, 골 배너 텍스트 등)
const particles = [];
let bannerAnnouncement = { text: '', subText: '', color: '#facc15', timer: 0 };

// 현재 키보드/모바일 입력 상태 (kickQueued / skillQueued: 짧게 눌러도 1회 발동 보장)
let mySelectedSkill = 'dash';

const inputState = {
  left: false,
  right: false,
  jump: false,
  kick: false,
  kickQueued: false,
  skill: false,
  skillQueued: false
};

// ==================== 입력 이벤트 바인딩 ====================
window.addEventListener('keydown', (e) => {
  if (document.activeElement && ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) {
    return;
  }
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') inputState.left = true;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') inputState.right = true;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') inputState.jump = true;
  if (e.code === 'Space') {
    e.preventDefault();
    inputState.kick = true;
    inputState.kickQueued = true;

    const isDisabled = localPredictedPlayer && ((localPredictedPlayer.stunTimer || 0) > 0 || (localPredictedPlayer.freezeTimer || 0) > 0);
    if (localPredictedPlayer && !isDisabled && (localPredictedPlayer.kickCooldown || 0) <= 0 && (localPredictedPlayer.kickTimer || 0) <= 0) {
      localPredictedPlayer.kickTimer = PLAYER_CFG.KICK_DURATION;
      localPredictedPlayer.kickCooldown = PLAYER_CFG.KICK_COOLDOWN;
      sfx.playSwing();
    }
  }
  if (e.code === 'KeyE') {
    e.preventDefault();
    inputState.skill = true;
    inputState.skillQueued = true;

    const isDisabled = localPredictedPlayer && ((localPredictedPlayer.stunTimer || 0) > 0 || (localPredictedPlayer.freezeTimer || 0) > 0);
    if (localPredictedPlayer && !isDisabled && (localPredictedPlayer.skillCooldown || 0) <= 0) {
      localPredictedPlayer.skillCooldown = PLAYER_CFG.SKILL_COOLDOWN;
      if (localPredictedPlayer.skill === 'dash') {
        localPredictedPlayer.dashTimer = PLAYER_CFG.DASH_DURATION;
      } else if (localPredictedPlayer.skill === 'fire') {
        localPredictedPlayer.fireChargeTimer = PLAYER_CFG.FIRE_BUFF_TIME;
      } else if (localPredictedPlayer.skill === 'giant') {
        localPredictedPlayer.giantTimer = PLAYER_CFG.GIANT_DURATION;
      }
    }
  }
  // 숫자키 1, 2, 3, 4로 감정표현 (😂, ✌️, 😢, 😝)
  const emoteKeyMap = {
    Digit1: 0, Numpad1: 0,
    Digit2: 1, Numpad2: 1,
    Digit3: 2, Numpad3: 2,
    Digit4: 3, Numpad4: 3
  };
  if (emoteKeyMap[e.code] !== undefined && !e.repeat) {
    const idx = emoteKeyMap[e.code];
    if (localPredictedPlayer) {
      localPredictedPlayer.emote = EMOTE_LIST[idx];
      localPredictedPlayer.emoteTimer = EMOTE_DURATION;
    }
    socket.emit('playerEmote', { index: idx });
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') inputState.left = false;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') inputState.right = false;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') inputState.jump = false;
  if (e.code === 'Space') inputState.kick = false;
  if (e.code === 'KeyE') inputState.skill = false;
});

// 모바일 터치 버튼 바인딩
function bindTouchButton(btnId, keyName) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  const setKey = (val, e) => {
    e.preventDefault();
    sfx.init();
    inputState[keyName] = val;
    const isDisabled = localPredictedPlayer && ((localPredictedPlayer.stunTimer || 0) > 0 || (localPredictedPlayer.freezeTimer || 0) > 0);
    if (keyName === 'kick' && val) {
      inputState.kickQueued = true;
      if (localPredictedPlayer && !isDisabled && (localPredictedPlayer.kickCooldown || 0) <= 0 && (localPredictedPlayer.kickTimer || 0) <= 0) {
        localPredictedPlayer.kickTimer = PLAYER_CFG.KICK_DURATION;
        localPredictedPlayer.kickCooldown = PLAYER_CFG.KICK_COOLDOWN;
        sfx.playSwing();
      }
    }
    if (keyName === 'skill' && val) {
      inputState.skillQueued = true;
      if (localPredictedPlayer && !isDisabled && (localPredictedPlayer.skillCooldown || 0) <= 0) {
        localPredictedPlayer.skillCooldown = PLAYER_CFG.SKILL_COOLDOWN;
        if (localPredictedPlayer.skill === 'dash') {
          localPredictedPlayer.dashTimer = PLAYER_CFG.DASH_DURATION;
        } else if (localPredictedPlayer.skill === 'fire') {
          localPredictedPlayer.fireChargeTimer = PLAYER_CFG.FIRE_BUFF_TIME;
        }
      }
    }
    btn.classList.toggle('pressed', val);
  };
  btn.addEventListener('pointerdown', (e) => setKey(true, e));
  btn.addEventListener('pointerup', (e) => setKey(false, e));
  btn.addEventListener('pointerleave', (e) => setKey(false, e));
  btn.addEventListener('pointercancel', (e) => setKey(false, e));
}

bindTouchButton('btnTouchLeft', 'left');
bindTouchButton('btnTouchRight', 'right');
bindTouchButton('btnTouchJump', 'jump');
bindTouchButton('btnTouchKick', 'kick');
bindTouchButton('btnTouchSkill', 'skill');

// ==================== 로비 UI 이벤트 핸들러 ====================
createRoomBtn.addEventListener('click', () => {
  sfx.init();
  homeError.textContent = '';
  const nickname = nicknameInput.value.trim() || '플레이어';

  socket.emit('createRoom', {
    nickname,
    playerToken,
    settings: {
      teamSize: Number(teamSizeSelect.value) || 2,
      matchDuration: Number(durationSelect.value) || 120,
      theme: themeSelect.value || 'grass',
      weather: weatherSelect.value || 'clear',
      itemsEnabled: itemsCheckbox.checked,
      teamAName: teamANameInput.value || 'Korea',
      teamBName: teamBNameInput.value || 'Brazil',
      fillWithBots: fillBotsCheckbox.checked,
      skill: mySelectedSkill
    }
  }, (res) => {
    if (res && res.ok) {
      currentRoomCode = res.code;
      mySlotIndex = res.slotIndex;
      showScreen('lobby');
    } else {
      homeError.textContent = (res && res.message) || '방 생성에 실패했습니다.';
    }
  });
});

joinRoomBtn.addEventListener('click', () => {
  sfx.init();
  homeError.textContent = '';
  const nickname = nicknameInput.value.trim() || '플레이어';
  const code = roomCodeInput.value.trim().toUpperCase();

  if (code.length !== 4) {
    homeError.textContent = '4자리 방 코드를 입력해주세요.';
    return;
  }

  socket.emit('joinRoom', { code, nickname, playerToken }, (res) => {
    if (res && res.ok) {
      currentRoomCode = res.code;
      mySlotIndex = res.slotIndex;
      if (res.state && res.state !== 'lobby') {
        showScreen('game');
      } else {
        showScreen('lobby');
      }
    } else {
      homeError.textContent = (res && res.message) || '방 입장에 실패했습니다.';
    }
  });
});

copyCodeBtn.addEventListener('click', () => {
  if (!currentRoomCode) return;
  navigator.clipboard?.writeText(currentRoomCode);
  copyCodeBtn.textContent = '복사됨!';
  setTimeout(() => { copyCodeBtn.textContent = '복사'; }, 1200);
});

teamSizeSelect.addEventListener('change', () => {
  socket.emit('updateSettings', { teamSize: Number(teamSizeSelect.value) });
});

durationSelect.addEventListener('change', () => {
  socket.emit('updateSettings', { matchDuration: Number(durationSelect.value) });
});

themeSelect.addEventListener('change', () => {
  socket.emit('updateSettings', { theme: themeSelect.value });
});

weatherSelect.addEventListener('change', () => {
  socket.emit('updateSettings', { weather: weatherSelect.value });
});

itemsCheckbox.addEventListener('change', () => {
  socket.emit('updateSettings', { itemsEnabled: itemsCheckbox.checked });
});

fillBotsCheckbox.addEventListener('change', () => {
  socket.emit('updateSettings', { fillWithBots: fillBotsCheckbox.checked });
});

teamANameInput.addEventListener('change', () => {
  socket.emit('updateSettings', { teamAName: teamANameInput.value });
});

teamBNameInput.addEventListener('change', () => {
  socket.emit('updateSettings', { teamBName: teamBNameInput.value });
});

readyBtn.addEventListener('click', () => {
  sfx.init();
  socket.emit('toggleReady');
});

backToLobbyBtn.addEventListener('click', () => {
  socket.emit('returnToLobby');
});

// 대기실 스킬 선택 카드 버튼 이벤트
document.querySelectorAll('.skill-card-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    sfx.init();
    const skill = btn.dataset.skill;
    if (!skill) return;
    mySelectedSkill = skill;
    document.querySelectorAll('.skill-card-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.skill === skill);
    });
    socket.emit('selectSkill', { skill });
  });
});

// 화면 전환 헬퍼
function showScreen(screenName) {
  homeOverlay.classList.toggle('hidden', screenName !== 'home');
  lobbyOverlay.classList.toggle('hidden', screenName !== 'lobby');
  resultOverlay.classList.toggle('hidden', screenName !== 'result');
  hud.classList.toggle('hidden', screenName !== 'game' && screenName !== 'result');
  mobileControls.classList.toggle('active', screenName === 'game');
}

// 슬롯 카드 1개 DOM 생성 헬퍼
function createSlotCardElement(slot, idx, isMe) {
  const card = document.createElement('div');
  card.className = 'slot-card' + (isMe ? ' my-slot' : '');
  card.dataset.slot = String(idx);

  if (!slot) {
    card.innerHTML = `
      <div class="slot-info" style="color:#94a3b8;">
        <span>빈 슬롯 (클릭하여 이동)</span>
      </div>
      <button class="btn-small bot-toggle-btn" data-slot="${idx}">+ AI 봇 채우기</button>
    `;
  } else {
    const roleTag = isMe ? ' (나)' : (slot.isBot ? ' 🤖' : '');
    const statusClass = slot.ready ? 'status-ready' : 'status-wait';
    const statusLabel = slot.disconnected
      ? '재접속 대기중...'
      : (slot.ready ? '준비 완료' : '대기 중');
    const sMeta = SKILL_META[slot.skill || 'dash'] || SKILL_META.dash;

    card.innerHTML = `
      <div class="slot-info">
        <span>${escapeHtml(slot.nickname)}${roleTag}</span>
        <span class="slot-skill-badge">${sMeta.icon} ${sMeta.name}</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px;">
        ${slot.isBot ? `<button class="btn-small bot-toggle-btn" data-slot="${idx}">제거</button>` : ''}
        <span class="slot-status ${statusClass}">${statusLabel}</span>
      </div>
    `;
  }

  // 슬롯 클릭 시 팀/자리 이동
  card.addEventListener('click', (e) => {
    if (e.target.classList.contains('bot-toggle-btn')) return;
    socket.emit('selectSlot', { slotIndex: idx });
  });

  // 봇 추가/제거 버튼
  const botBtn = card.querySelector('.bot-toggle-btn');
  if (botBtn) {
    botBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      socket.emit('toggleBotSlot', { slotIndex: idx });
    });
  }

  return card;
}

// 로비 UI 렌더링 (1v1 / 2v2 / 3v3 동적 슬롯 지원)
function renderLobbyUI(data) {
  lobbyData = data;
  lobbyRoomCode.textContent = data.code;

  const teamSize = Number(data.settings.teamSize) || 2;

  // 내 슬롯 인덱스 갱신
  const foundIdx = data.slots.findIndex(s => s && s.playerToken === playerToken);
  if (foundIdx !== -1) mySlotIndex = foundIdx;

  // 방 설정 동기화
  teamSizeSelect.value = String(teamSize);
  durationSelect.value = String(data.settings.matchDuration);
  themeSelect.value = data.settings.theme || 'grass';
  weatherSelect.value = data.settings.weather || 'clear';
  itemsCheckbox.checked = data.settings.itemsEnabled !== undefined ? !!data.settings.itemsEnabled : true;
  fillBotsCheckbox.checked = !!data.settings.fillWithBots;
  if (document.activeElement !== teamANameInput) {
    teamANameInput.value = data.settings.teamAName;
  }
  if (document.activeElement !== teamBNameInput) {
    teamBNameInput.value = data.settings.teamBName;
  }

  hudTeamAName.textContent = data.settings.teamAName;
  hudTeamBName.textContent = data.settings.teamBName;
  hudSubStatus.textContent = `${teamSize} vs ${teamSize} HEAD SOCCER`;

  // A팀(0 ~ teamSize-1) 및 B팀(teamSize ~ 2*teamSize-1) 슬롯 카드 렌더링
  teamASlots.innerHTML = '';
  teamBSlots.innerHTML = '';

  data.slots.forEach((slot, idx) => {
    const isMe = slot && slot.playerToken === playerToken;
    const card = createSlotCardElement(slot, idx, isMe);
    if (idx < teamSize) {
      teamASlots.appendChild(card);
    } else {
      teamBSlots.appendChild(card);
    }
  });

  // 내 준비 버튼 및 스킬 선택 상태 동기화
  const mySlot = data.slots[mySlotIndex];
  if (mySlot) {
    readyBtn.classList.toggle('is-ready', !!mySlot.ready);
    readyBtn.textContent = mySlot.ready ? '준비 해제 (READY 완료!)' : '준비 완료 (READY)';
    if (mySlot.skill) {
      mySelectedSkill = mySlot.skill;
      document.querySelectorAll('.skill-card-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.skill === mySelectedSkill);
      });
    }
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

// ==================== Socket.io 서버 수신 이벤트 ====================
socket.on('lobbyUpdate', (data) => {
  renderLobbyUI(data);
  if (data.state === 'lobby') {
    showScreen('lobby');
  }
});

socket.on('matchStart', ({ settings, countdown }) => {
  sfx.init();
  sfx.playWhistle();
  localPredictedPlayer = null;
  pendingInputs.length = 0;
  renderEntities.clear();

  hudTeamAName.textContent = settings.teamAName;
  hudTeamBName.textContent = settings.teamBName;
  showScreen('game');
  bannerAnnouncement = {
    text: String(countdown),
    subText: `${settings.teamSize} vs ${settings.teamSize} KICK OFF 준비!`,
    color: '#facc15',
    timer: 1.0
  };
});

socket.on('gameEvents', (events) => {
  for (const ev of events) {
    if (ev.type === 'item') {
      sfx.playItem();
      spawnHitParticles(ev.x, ev.y, ev.color || '#facc15', 28);
      bannerAnnouncement = {
        text: `🎁 ${ev.itemName}`,
        subText: `${ev.pickerName} 아이템 박스 획득!`,
        color: ev.color || '#facc15',
        timer: 1.5
      };
    } else if (ev.type === 'emote') {
      sfx.playEmote();
    } else if (ev.type === 'skill') {
      if (ev.skill === 'dash') {
        sfx.playDash();
        spawnHitParticles(ev.x, ev.y, '#facc15', 22);
      } else if (ev.skill === 'fire' || ev.skill === 'fire_hit') {
        sfx.playFire();
        spawnHitParticles(ev.x, ev.y, '#f97316', 26);
        spawnHitParticles(ev.x, ev.y, '#facc15', 16);
      } else if (ev.skill === 'freeze') {
        sfx.playFreeze();
        spawnHitParticles(ev.x, ev.y, '#38bdf8', 26);
        spawnHitParticles(ev.x, ev.y, '#e0f2fe', 16);
      } else if (ev.skill === 'giant') {
        sfx.playGiant();
        spawnHitParticles(ev.x, ev.y, '#a855f7', 28);
        spawnHitParticles(ev.x, ev.y, '#facc15', 16);
      }
    } else if (ev.type === 'stomp') {
      sfx.playStomp();
      spawnHitParticles(ev.x, ev.y, '#facc15', 18);
      spawnHitParticles(ev.x, ev.y, '#fb7185', 10);
    } else if (ev.type === 'swing') {
      // 다른 플레이어나 봇이 헛발질/킥 모션을 할 때도 바람 소리 재생
      if (ev.slotIndex !== mySlotIndex) {
        sfx.playSwing();
      }
    } else if (ev.type === 'kick') {
      sfx.playKick();
      spawnHitParticles(ev.x, ev.y, '#facc15', 16);
    } else if (ev.type === 'head') {
      sfx.playHead();
      spawnHitParticles(ev.x, ev.y, '#ffffff', 10);
    } else if (ev.type === 'bounce') {
      sfx.playBounce();
    } else if (ev.type === 'countdown') {
      bannerAnnouncement = {
        text: String(ev.count),
        subText: 'GET READY!',
        color: '#facc15',
        timer: 0.95
      };
    } else if (ev.type === 'whistle') {
      sfx.playWhistle();
      if (ev.reason === 'kickoff') {
        bannerAnnouncement = { text: 'KICK OFF!', subText: '', color: '#4ade80', timer: 1.0 };
      } else if (ev.reason === 'goldengoal') {
        bannerAnnouncement = {
          text: 'GOLDEN GOAL!',
          subText: '먼저 득점하는 팀이 즉시 승리합니다!',
          color: '#fb7185',
          timer: 2.2
        };
      } else if (ev.message) {
        bannerAnnouncement = {
          text: 'CENTER RESET',
          subText: ev.message,
          color: '#38bdf8',
          timer: 1.8
        };
      }
    } else if (ev.type === 'goal') {
      sfx.playGoal();
      const teamName = ev.scoringTeam === 'A'
        ? (lobbyData?.settings?.teamAName || 'Team A')
        : (lobbyData?.settings?.teamBName || 'Team B');
      bannerAnnouncement = {
        text: 'GOAL!!!',
        subText: `${teamName} 득점!`,
        color: ev.scoringTeam === 'A' ? '#f87171' : '#60a5fa',
        timer: 2.0
      };
      spawnHitParticles(FIELD.WIDTH / 2, 360, '#facc15', 40);
      spawnHitParticles(FIELD.WIDTH / 2, 360, '#38bdf8', 35);
    }
  }
});

socket.on('gameState', (state) => {
  latestServerState = state;
  const teamSize = state.teamSize || lobbyData?.settings?.teamSize || 2;

  hudScoreA.textContent = state.scores.A;
  hudScoreB.textContent = state.scores.B;

  if (state.isGoldenGoal) {
    hudTimer.textContent = 'GOLDEN GOAL';
    hudTimer.classList.add('golden-goal');
    hudSubStatus.textContent = '연장전 (선취점 승리)';
  } else {
    hudTimer.classList.remove('golden-goal');
    const totalSec = Math.ceil(state.timeRemaining);
    const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const secs = String(totalSec % 60).padStart(2, '0');
    hudTimer.textContent = `${mins}:${secs}`;
    hudSubStatus.textContent = `${teamSize} vs ${teamSize} HEAD SOCCER`;
  }

  if (state.state === 'gameover') {
    const teamA = lobbyData?.settings?.teamAName || 'Korea';
    const teamB = lobbyData?.settings?.teamBName || 'Brazil';
    const winName = state.winner === 'A' ? teamA : teamB;
    resultTitle.textContent = `🏆 ${winName} 승리!`;
    resultScoreText.textContent = `${teamA} ${state.scores.A} : ${state.scores.B} ${teamB}`;
    showScreen('result');
  }

  // 엔티티별 서버 화해(Reconciliation) 및 보간 타겟 갱신
  for (const srvEnt of state.entities) {
    if (srvEnt.slotIndex === mySlotIndex && !srvEnt.isBot) {
      if (!localPredictedPlayer) {
        localPredictedPlayer = { ...srvEnt };
      } else {
        const reconciled = {
          ...srvEnt,
          kickCooldown: localPredictedPlayer.kickCooldown || 0
        };

        while (pendingInputs.length > 0 && pendingInputs[0].seq <= srvEnt.seq) {
          pendingInputs.shift();
        }

        for (const pending of pendingInputs) {
          stepPlayerPhysicsClient(reconciled, pending);
        }

        const errDist = Math.hypot(reconciled.x - localPredictedPlayer.x, reconciled.y - localPredictedPlayer.y);
        if (errDist > 85 || state.state !== 'playing') {
          localPredictedPlayer.x = reconciled.x;
          localPredictedPlayer.y = reconciled.y;
        } else {
          localPredictedPlayer.x += (reconciled.x - localPredictedPlayer.x) * 0.35;
          localPredictedPlayer.y += (reconciled.y - localPredictedPlayer.y) * 0.35;
        }
        localPredictedPlayer.vx = reconciled.vx;
        localPredictedPlayer.vy = reconciled.vy;
        localPredictedPlayer.onGround = reconciled.onGround;
        localPredictedPlayer.facing = reconciled.facing;
        localPredictedPlayer.kickTimer = Math.max(localPredictedPlayer.kickTimer || 0, reconciled.kickTimer || 0);
        localPredictedPlayer.stunTimer = reconciled.stunTimer || 0;
        localPredictedPlayer.freezeTimer = reconciled.freezeTimer || 0;
        localPredictedPlayer.skill = srvEnt.skill || 'dash';
        localPredictedPlayer.skillCooldown = srvEnt.skillCooldown || 0;
        localPredictedPlayer.dashTimer = Math.max(localPredictedPlayer.dashTimer || 0, srvEnt.dashTimer || 0);
        localPredictedPlayer.fireChargeTimer = srvEnt.fireChargeTimer || 0;
        localPredictedPlayer.giantTimer = Math.max(localPredictedPlayer.giantTimer || 0, srvEnt.giantTimer || 0);
        localPredictedPlayer.speedBoostTimer = srvEnt.speedBoostTimer || 0;
        localPredictedPlayer.emote = srvEnt.emote || localPredictedPlayer.emote || null;
        localPredictedPlayer.emoteTimer = Math.max(localPredictedPlayer.emoteTimer || 0, srvEnt.emoteTimer || 0);
        localPredictedPlayer.nickname = srvEnt.nickname;
        localPredictedPlayer.team = srvEnt.team;
      }
    } else {
      const existing = renderEntities.get(srvEnt.slotIndex);
      if (!existing || Math.hypot(srvEnt.x - existing.x, srvEnt.y - existing.y) > 220) {
        renderEntities.set(srvEnt.slotIndex, { ...srvEnt });
      } else {
        existing.targetX = srvEnt.x;
        existing.targetY = srvEnt.y;
        existing.vx = srvEnt.vx;
        existing.vy = srvEnt.vy;
        existing.facing = srvEnt.facing;
        existing.kickTimer = srvEnt.kickTimer;
        existing.stunTimer = srvEnt.stunTimer || 0;
        existing.freezeTimer = srvEnt.freezeTimer || 0;
        existing.skill = srvEnt.skill || 'dash';
        existing.skillCooldown = srvEnt.skillCooldown || 0;
        existing.dashTimer = srvEnt.dashTimer || 0;
        existing.fireChargeTimer = srvEnt.fireChargeTimer || 0;
        existing.giantTimer = srvEnt.giantTimer || 0;
        existing.speedBoostTimer = srvEnt.speedBoostTimer || 0;
        existing.emote = srvEnt.emote || null;
        existing.emoteTimer = srvEnt.emoteTimer || 0;
        existing.nickname = srvEnt.nickname;
        existing.team = srvEnt.team;
      }
    }
  }
});

// ==================== 클라이언트 측 예측 물리 함수 (서버와 동일) ====================
function stepPlayerPhysicsClient(ent, input) {
  const currentTheme = latestServerState?.theme || lobbyData?.settings?.theme || 'grass';
  const themeCfg = THEMES[currentTheme] || THEMES.grass;

  if (ent.stunTimer > 0) ent.stunTimer = Math.max(0, ent.stunTimer - DT);
  if (ent.freezeTimer > 0) ent.freezeTimer = Math.max(0, ent.freezeTimer - DT);
  if (ent.skillCooldown > 0) ent.skillCooldown = Math.max(0, ent.skillCooldown - DT);
  if (ent.dashTimer > 0) ent.dashTimer = Math.max(0, ent.dashTimer - DT);
  if (ent.fireChargeTimer > 0) ent.fireChargeTimer = Math.max(0, ent.fireChargeTimer - DT);
  if (ent.giantTimer > 0) ent.giantTimer = Math.max(0, ent.giantTimer - DT);
  if (ent.speedBoostTimer > 0) ent.speedBoostTimer = Math.max(0, ent.speedBoostTimer - DT);
  if (ent.emoteTimer > 0) {
    ent.emoteTimer = Math.max(0, ent.emoteTimer - DT);
    if (ent.emoteTimer <= 0) ent.emote = null;
  }

  const isDisabled = (ent.stunTimer || 0) > 0 || (ent.freezeTimer || 0) > 0;

  let moveDir = 0;
  if (!isDisabled) {
    if (input.left) moveDir -= 1;
    if (input.right) moveDir += 1;
  }

  const speedMul = (ent.speedBoostTimer || 0) > 0 ? 1.42 : 1.0;

  if ((ent.dashTimer || 0) > 0 && !isDisabled) {
    if (moveDir !== 0) ent.facing = moveDir;
    ent.vx = ent.facing * PLAYER_CFG.DASH_SPEED;
  } else {
    const targetVx = moveDir * PLAYER_CFG.SPEED * speedMul;
    if (themeCfg.playerAccel >= 1.0) {
      ent.vx = targetVx;
    } else {
      ent.vx += (targetVx - ent.vx) * themeCfg.playerAccel;
      if (Math.abs(ent.vx) < 5 && moveDir === 0) ent.vx = 0;
    }
    if (moveDir !== 0) ent.facing = moveDir;
  }

  if (!isDisabled && input.jump && ent.onGround) {
    ent.vy = PLAYER_CFG.JUMP_VY * themeCfg.jumpMul;
    ent.onGround = false;
  }

  if (ent.kickCooldown > 0) ent.kickCooldown = Math.max(0, ent.kickCooldown - DT);
  if (ent.kickTimer > 0) ent.kickTimer = Math.max(0, ent.kickTimer - DT);

  if (!isDisabled && input.kick && ent.kickCooldown <= 0 && ent.kickTimer <= 0) {
    ent.kickTimer = PLAYER_CFG.KICK_DURATION;
    ent.kickCooldown = PLAYER_CFG.KICK_COOLDOWN;
  }

  ent.vy += PLAYER_CFG.GRAVITY * themeCfg.playerGravityMul * DT;
  ent.x += ent.vx * DT;
  ent.y += ent.vy * DT;

  const headR = (ent.giantTimer || 0) > 0 ? PLAYER_CFG.HEAD_R * PLAYER_CFG.GIANT_SCALE : PLAYER_CFG.HEAD_R;
  const floorY = FIELD.GROUND_Y - headR;
  if (ent.y >= floorY) {
    ent.y = floorY;
    ent.vy = 0;
    ent.onGround = true;
  }

  const minX = headR + 12;
  const maxX = FIELD.WIDTH - headR - 12;
  if (ent.x < minX) ent.x = minX;
  if (ent.x > maxX) ent.x = maxX;
}

// 60Hz 클라이언트 입력 전송 및 로컬 예측 루프
setInterval(() => {
  if (!latestServerState) return;
  if (latestServerState.state !== 'playing' && latestServerState.state !== 'goal') return;

  inputSeq++;
  const kickNow = inputState.kick || inputState.kickQueued;
  const skillNow = inputState.skill || inputState.skillQueued;
  inputState.kickQueued = false;
  inputState.skillQueued = false;

  const packet = {
    left: inputState.left,
    right: inputState.right,
    jump: inputState.jump,
    kick: kickNow,
    skill: skillNow,
    seq: inputSeq
  };

  socket.emit('playerInput', packet);

  if (latestServerState.state === 'playing' && localPredictedPlayer) {
    pendingInputs.push(packet);
    if (pendingInputs.length > 60) pendingInputs.shift();
    stepPlayerPhysicsClient(localPredictedPlayer, packet);
  }
}, 1000 / 60);

// ==================== 파티클 이펙트 ====================
function spawnHitParticles(x, y, color, count = 12) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 100 + Math.random() * 340;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 80,
      r: 4 + Math.random() * 5,
      color,
      alpha: 1.0
    });
  }
}

// ==================== Canvas 그래픽 렌더링 (1920x1080 대형 경기장 + 테마 & 날씨 & 아이템 박스) ====================

// 우주 테마 별 배경 및 날씨 파티클 초기화
const spaceStars = Array.from({ length: 70 }, () => ({
  x: Math.random() * FIELD.WIDTH,
  y: Math.random() * (FIELD.GROUND_Y - 80),
  r: 1.2 + Math.random() * 2.4,
  phase: Math.random() * Math.PI * 2
}));

const weatherDrops = Array.from({ length: 95 }, () => ({
  x: Math.random() * FIELD.WIDTH,
  y: Math.random() * FIELD.HEIGHT,
  len: 14 + Math.random() * 14,
  speed: 520 + Math.random() * 340,
  r: 2.5 + Math.random() * 3.5,
  drift: Math.random() * Math.PI * 2
}));

// 1. 경기장 테마별(잔디 / 얼음 / 우주) 배경 및 코트 그리기
function drawStadium() {
  const theme = latestServerState?.theme || lobbyData?.settings?.theme || 'grass';
  const weather = latestServerState?.weather || lobbyData?.settings?.weather || 'clear';

  // 하늘 그라데이션 배경
  const skyGrad = ctx.createLinearGradient(0, 0, 0, FIELD.GROUND_Y);
  if (theme === 'space') {
    skyGrad.addColorStop(0, '#030712');
    skyGrad.addColorStop(0.55, '#0f172a');
    skyGrad.addColorStop(1, '#1e1b4b');
  } else if (theme === 'ice') {
    skyGrad.addColorStop(0, '#0369a1');
    skyGrad.addColorStop(0.55, '#7dd3fc');
    skyGrad.addColorStop(1, '#e0f2fe');
  } else if (weather === 'rain') {
    skyGrad.addColorStop(0, '#1e293b');
    skyGrad.addColorStop(0.6, '#475569');
    skyGrad.addColorStop(1, '#94a3b8');
  } else {
    skyGrad.addColorStop(0, '#0284c7');
    skyGrad.addColorStop(0.55, '#38bdf8');
    skyGrad.addColorStop(1, '#bae6fd');
  }
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, FIELD.WIDTH, FIELD.GROUND_Y);

  if (theme === 'space') {
    // 우주 테마: 반짝이는 별들과 토성 행성
    const t = performance.now() * 0.003;
    for (const st of spaceStars) {
      ctx.fillStyle = `rgba(255, 255, 255, ${0.4 + 0.6 * Math.abs(Math.sin(t + st.phase))})`;
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }
    // 토성 장식
    ctx.save();
    ctx.translate(1520, 210);
    ctx.fillStyle = '#c084fc';
    ctx.beginPath();
    ctx.arc(0, 0, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(233, 213, 255, 0.7)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.ellipse(0, 0, 96, 22, -0.25, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  } else {
    // 구름 장식
    ctx.fillStyle = weather === 'rain' ? 'rgba(100, 116, 139, 0.65)' : 'rgba(255, 255, 255, 0.55)';
    drawCloud(280, 170, 1.3);
    drawCloud(780, 130, 1.1);
    drawCloud(1250, 185, 1.4);
    drawCloud(1660, 140, 1.15);
  }

  // 경기장 광고판 / 펜스
  ctx.fillStyle = theme === 'ice' ? '#0c4a6e' : '#0f172a';
  ctx.fillRect(0, FIELD.GROUND_Y - 48, FIELD.WIDTH, 48);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, FIELD.GROUND_Y - 48);
  ctx.lineTo(FIELD.WIDTH, FIELD.GROUND_Y - 48);
  ctx.stroke();

  // 테마별 바닥 줄무늬
  const stripeCount = 20;
  const stripeWidth = FIELD.WIDTH / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    if (theme === 'ice') {
      ctx.fillStyle = i % 2 === 0 ? '#bae6fd' : '#7dd3fc';
    } else if (theme === 'space') {
      ctx.fillStyle = i % 2 === 0 ? '#312e81' : '#1e1b4b';
    } else {
      ctx.fillStyle = i % 2 === 0 ? '#16a34a' : '#15803d';
    }
    ctx.fillRect(i * stripeWidth, FIELD.GROUND_Y, stripeWidth + 1, FIELD.HEIGHT - FIELD.GROUND_Y);
  }

  // 바닥 상단 하이라이트 라인
  ctx.fillStyle = theme === 'ice' ? '#f0f9ff' : (theme === 'space' ? '#818cf8' : '#4ade80');
  ctx.fillRect(0, FIELD.GROUND_Y, FIELD.WIDTH, 6);

  // 배경 대형 센터서클 마크
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(FIELD.WIDTH / 2, FIELD.GROUND_Y - 150, 115, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.stroke();

  // 바닥 하프라인 & 바닥 타원형 센터서클
  ctx.strokeStyle = theme === 'ice' ? 'rgba(2, 132, 199, 0.65)' : 'rgba(255, 255, 255, 0.85)';
  ctx.beginPath();
  ctx.moveTo(FIELD.WIDTH / 2, FIELD.GROUND_Y);
  ctx.lineTo(FIELD.WIDTH / 2, FIELD.HEIGHT);
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(FIELD.WIDTH / 2, FIELD.GROUND_Y + 68, 145, 38, 0, 0, Math.PI * 2);
  ctx.stroke();

  // 센터 스팟
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(FIELD.WIDTH / 2, FIELD.GROUND_Y + 68, 8, 0, Math.PI * 2);
  ctx.fill();
}

// 공중 랜덤 아이템 박스(`?`) 및 골대 방어막 렌더링
function drawItemBoxesAndShields() {
  if (!latestServerState) return;

  // 1) 골대 방어막(Shield) 렌더링
  const shields = latestServerState.goalShields;
  if (shields) {
    if (shields.A > 0) {
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 18;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(FIELD.GOAL_WIDTH + 6, FIELD.GOAL_TOP_Y);
      ctx.lineTo(FIELD.GOAL_WIDTH + 6, FIELD.GROUND_Y);
      ctx.stroke();
      ctx.restore();
    }
    if (shields.B > 0) {
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 18;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(FIELD.WIDTH - FIELD.GOAL_WIDTH - 6, FIELD.GOAL_TOP_Y);
      ctx.lineTo(FIELD.WIDTH - FIELD.GOAL_WIDTH - 6, FIELD.GROUND_Y);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2) 공중 아이템 박스(`?`) 렌더링
  const boxes = latestServerState.itemBoxes || [];
  const t = performance.now() * 0.005;
  for (const box of boxes) {
    const bobY = box.y + Math.sin(t + box.x) * 9;
    ctx.save();
    ctx.translate(box.x, bobY);
    ctx.rotate(Math.sin(t * 0.8 + box.x) * 0.12);

    // 후광
    ctx.fillStyle = 'rgba(250, 204, 21, 0.25)';
    ctx.beginPath();
    ctx.arc(0, 0, box.r + 12, 0, Math.PI * 2);
    ctx.fill();

    // 황금 미스터리 박스 본체
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-26, -26, 52, 52, 12);
    ctx.fill();
    ctx.stroke();

    // 물음표 텍스트
    ctx.font = '900 32px "Pretendard", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0f172a';
    ctx.fillText('?', 2, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('?', 0, 0);

    ctx.restore();
  }
}

// 날씨 효과 (폭우 / 폭설 / 강풍) 렌더링
function drawWeatherEffects(dt) {
  const weather = latestServerState?.weather || lobbyData?.settings?.weather || 'clear';
  if (weather === 'clear') return;

  const windDir = latestServerState?.windDir || 1;

  ctx.save();
  if (weather === 'rain') {
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const d of weatherDrops) {
      d.y += d.speed * 1.35 * dt;
      d.x -= 110 * dt;
      if (d.y > FIELD.HEIGHT) { d.y = -20; d.x = Math.random() * FIELD.WIDTH; }
      if (d.x < 0) d.x += FIELD.WIDTH;
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - 5, d.y + d.len);
    }
    ctx.stroke();
  } else if (weather === 'snow') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
    for (const d of weatherDrops) {
      d.y += d.speed * 0.28 * dt;
      d.x += Math.sin(performance.now() * 0.002 + d.drift) * 45 * dt;
      if (d.y > FIELD.HEIGHT) { d.y = -10; d.x = Math.random() * FIELD.WIDTH; }
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (weather === 'wind') {
    // 강풍 스트림 라인 및 상단 풍향 표시
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < 28; i++) {
      const d = weatherDrops[i];
      d.x += windDir * d.speed * 1.2 * dt;
      if (d.x > FIELD.WIDTH + 60) d.x = -60;
      if (d.x < -60) d.x = FIELD.WIDTH + 60;
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + windDir * 70, d.y);
    }
    ctx.stroke();

    // 화면 상단 타이머 아래쪽(여유 공간)에 겹치지 않게 풍향 안내 배지 표시
    const badgeY = 165;
    ctx.font = '800 22px "Pretendard", "Malgun Gothic", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(FIELD.WIDTH / 2 - 140, badgeY - 20, 280, 40, 12);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(windDir > 0 ? '💨 강풍 방향: ➔ 오른쪽' : '💨 강풍 방향: ⬅ 왼쪽', FIELD.WIDTH / 2, badgeY + 1);
  }
  ctx.restore();
}

function drawCloud(cx, cy, scale) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.arc(0, 0, 28, 0, Math.PI * 2);
  ctx.arc(26, -6, 22, 0, Math.PI * 2);
  ctx.arc(50, 2, 24, 0, Math.PI * 2);
  ctx.arc(-24, 4, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// 2. 양 끝 골대 및 골망(Net) 그리기
function drawGoals() {
  drawSingleGoal(0, FIELD.GOAL_TOP_Y, FIELD.GOAL_WIDTH, FIELD.GOAL_HEIGHT, true);
  drawSingleGoal(FIELD.WIDTH - FIELD.GOAL_WIDTH, FIELD.GOAL_TOP_Y, FIELD.GOAL_WIDTH, FIELD.GOAL_HEIGHT, false);
}

function drawSingleGoal(x, y, w, h, isLeft) {
  ctx.save();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(x, y, w, h);

  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
  ctx.lineWidth = 2;
  const step = 20;
  for (let i = -h; i < w + h; i += step) {
    ctx.moveTo(x + i, y);
    ctx.lineTo(x + i - h, y + h);
    ctx.moveTo(x + i, y);
    ctx.lineTo(x + i + h, y + h);
  }
  ctx.stroke();
  ctx.restore();

  // 골대 기둥 및 크로스바 프레임
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  if (isLeft) {
    ctx.moveTo(x + 5, y + h);
    ctx.lineTo(x + 5, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h);
  } else {
    ctx.moveTo(x + w - 5, y + h);
    ctx.lineTo(x + w - 5, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + h);
  }
  ctx.stroke();

  const postX = isLeft ? x + w : x;
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.arc(postX, y, FIELD.CROSSBAR_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

// 3. 귀여운 2등신 캐릭터 그리기 (A팀 3종 팔레트 / B팀 3종 팔레트)
const TEAM_A_PALETTES = [
  { jersey: '#ef4444', jerseyTrim: '#fee2e2', skin: '#ffedd5', hair: '#1e293b', shoe: '#dc2626', headband: '#ef4444' },
  { jersey: '#dc2626', jerseyTrim: '#fef08a', skin: '#fde68a', hair: '#b45309', shoe: '#991b1b', headband: '#facc15' },
  { jersey: '#f97316', jerseyTrim: '#ffedd5', skin: '#fed7aa', hair: '#3f271d', shoe: '#c2410c', headband: '#fb923c' }
];

const TEAM_B_PALETTES = [
  { jersey: '#2563eb', jerseyTrim: '#fef08a', skin: '#fed7aa', hair: '#3f271d', shoe: '#1d4ed8', headband: '#3b82f6' },
  { jersey: '#0284c7', jerseyTrim: '#bae6fd', skin: '#ffedd5', hair: '#0f172a', shoe: '#0369a1', headband: '#38bdf8' },
  { jersey: '#4f46e5', jerseyTrim: '#e0e7ff', skin: '#fde68a', hair: '#1e1b4b', shoe: '#3730a3', headband: '#818cf8' }
];

function drawCharacter(ent, isMe) {
  const isTeamA = ent.team === 'A';
  const palList = isTeamA ? TEAM_A_PALETTES : TEAM_B_PALETTES;
  const pal = palList[ent.slotIndex % palList.length];
  const isGiant = (ent.giantTimer || 0) > 0;
  const charScale = isGiant ? PLAYER_CFG.GIANT_SCALE : 1.0;
  const r = PLAYER_CFG.HEAD_R;

  let swingProgress = 0;
  if (ent.kickTimer > 0) {
    const norm = 1 - (ent.kickTimer / PLAYER_CFG.KICK_DURATION);
    swingProgress = Math.sin(norm * Math.PI);
  }
  const baseAngle = Math.PI / 2 - ent.facing * 0.28;
  const swingAngle = baseAngle - ent.facing * (swingProgress * 1.45);
  const reach = PLAYER_CFG.FOOT_DIST + swingProgress * 26;
  const footX = Math.cos(swingAngle) * reach;
  const footY = Math.sin(swingAngle) * reach;

  ctx.save();

  // 바닥 그림자
  const shadowScale = Math.max(0.35, 1 - (FIELD.GROUND_Y - r * charScale - ent.y) / 480) * charScale;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.beginPath();
  ctx.ellipse(ent.x, FIELD.GROUND_Y + 5, 30 * shadowScale, 9 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  // 거대화(Giant) 발동 중 보라빛 거인 오라 이펙트
  if (isGiant) {
    ctx.save();
    const gGrad = ctx.createRadialGradient(ent.x, ent.y, r * charScale * 0.5, ent.x, ent.y, r * charScale + 26);
    gGrad.addColorStop(0, 'rgba(168, 85, 247, 0.55)');
    gGrad.addColorStop(1, 'rgba(168, 85, 247, 0)');
    ctx.fillStyle = gGrad;
    ctx.beginPath();
    ctx.arc(ent.x, ent.y, r * charScale + 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 1) 대시(Dash) 발동 중 스피드 잔상 이펙트
  if ((ent.dashTimer || 0) > 0) {
    for (let g = 1; g <= 3; g++) {
      ctx.save();
      ctx.globalAlpha = 0.36 - g * 0.09;
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.arc(ent.x - ent.facing * g * 24, ent.y, r * charScale * 0.92, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // 1-2) 아이템 스피드 부스트 발동 중 초록색 바람 잔상 이펙트
  if ((ent.speedBoostTimer || 0) > 0 && (ent.dashTimer || 0) <= 0) {
    for (let g = 1; g <= 2; g++) {
      ctx.save();
      ctx.globalAlpha = 0.32 - g * 0.1;
      ctx.fillStyle = '#4ade80';
      ctx.beginPath();
      ctx.arc(ent.x - ent.facing * g * 18, ent.y, r * charScale * 0.88, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // 2) 파이어 샷(Fire Shot) 충전 중 타오르는 불꽃 오라 이펙트
  if ((ent.fireChargeTimer || 0) > 0) {
    const pulse = Math.sin(performance.now() * 0.02) * 5;
    ctx.save();
    const fireGrad = ctx.createRadialGradient(ent.x, ent.y, r * charScale * 0.6, ent.x, ent.y, r * charScale + 22 + pulse);
    fireGrad.addColorStop(0, 'rgba(250, 204, 21, 0.7)');
    fireGrad.addColorStop(0.6, 'rgba(249, 115, 22, 0.55)');
    fireGrad.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = fireGrad;
    ctx.beginPath();
    ctx.arc(ent.x, ent.y, r * charScale + 22 + pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 캐릭터 본체 스케일 변환 (거대화 시 2배 확대)
  ctx.save();
  ctx.translate(ent.x, ent.y);
  ctx.scale(charScale, charScale);

  // 킥 스윙 시 역동적인 원호 바람 궤적(슬래시 이펙트) 표시
  if (ent.kickTimer > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
    ctx.lineWidth = 10 * swingProgress + 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (ent.facing === 1) {
      ctx.arc(0, 0, reach + 6, swingAngle, baseAngle);
    } else {
      ctx.arc(0, 0, reach + 6, baseAngle, swingAngle);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 작은 유니폼 몸통
  ctx.fillStyle = pal.jersey;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(-14, r - 11, 28, 20, 7);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = pal.jerseyTrim;
  ctx.fillRect(-5, r - 9, 10, 16);

  // 발(축구화) 그리기
  ctx.save();
  ctx.translate(footX, footY);
  ctx.rotate(swingAngle - Math.PI / 2);

  if (ent.kickTimer > 0) {
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.75)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, PLAYER_CFG.FOOT_R + 7, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = pal.shoe;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(ent.facing * 4, 0, PLAYER_CFG.FOOT_R + 4, PLAYER_CFG.FOOT_R - 3, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-4, -5);
  ctx.lineTo(4, 5);
  ctx.stroke();
  ctx.restore();

  // 큰 머리
  ctx.fillStyle = pal.skin;
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // 머리카락 & 헤어밴드
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = pal.hair;
  ctx.beginPath();
  ctx.arc(-ent.facing * 6, -13, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = pal.headband;
  ctx.fillRect(-r, -15, r * 2, 8);
  ctx.restore();

  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  // 눈 & 눈동자 (스턴 상태일 때는 어지러운 X자 눈 표시)
  const isStunned = (ent.stunTimer || 0) > 0;
  const eyeX = ent.facing * 13;
  const eyeY = -1;

  if (isStunned) {
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(eyeX - 6, eyeY - 6);
    ctx.lineTo(eyeX + 6, eyeY + 6);
    ctx.moveTo(eyeX + 6, eyeY - 6);
    ctx.lineTo(eyeX - 6, eyeY + 6);
    ctx.stroke();
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(eyeX, eyeY, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const angleToBall = Math.atan2(renderBall.y - (ent.y + eyeY), renderBall.x - (ent.x + eyeX));
    const pupilX = eyeX + Math.cos(angleToBall) * 3.4;
    const pupilY = eyeY + Math.sin(angleToBall) * 3.4;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(pupilX, pupilY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(pupilX - 1.3, pupilY - 1.3, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // 볼터치 & 입
  ctx.fillStyle = 'rgba(244, 63, 94, 0.35)';
  ctx.beginPath();
  ctx.ellipse(ent.facing * 6, 11, 5.5, 3.2, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  if (isStunned) {
    ctx.arc(ent.facing * 13, 13, 4.5, 0, Math.PI * 2);
  } else if (ent.kickTimer > 0) {
    ctx.arc(ent.facing * 15, 13, 4.5, 0, Math.PI * 2);
  } else {
    ctx.arc(ent.facing * 13, 10, 5.5, 0.15 * Math.PI, 0.85 * Math.PI);
  }
  ctx.stroke();

  // 스턴 상태일 때 머리 위에서 빙글빙글 도는 노란 별(★) 이펙트
  if (isStunned) {
    const t = performance.now() * 0.008;
    for (let i = 0; i < 3; i++) {
      const a = t + (i * Math.PI * 2) / 3;
      const sx = Math.cos(a) * 28;
      const sy = -r - 6 + Math.sin(a) * 7;
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.8;
      drawPolygon(sx, sy, 6.5, 5, a);
      ctx.fill();
      ctx.stroke();
    }
  }

  // 3) 빙결(Freeze) 상태일 때 반투명 얼음 결정 블록 오버레이
  if ((ent.freezeTimer || 0) > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.52)';
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(-r - 10, -r - 10, (r + 10) * 2, (r + 22) * 2, 14);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-r + 4, -r + 2);
    ctx.lineTo(-r + 18, -r + 16);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore(); // 캐릭터 스케일 변환 복원

  // 머리 위 닉네임 및 스킬 쿨타임 게이지 표시 (거대화 높이에 맞춰 자동 조정)
  const nameY = ent.y - r * charScale - 24;
  ctx.font = '800 18px "Pretendard", "Malgun Gothic", sans-serif';
  ctx.textAlign = 'center';

  const sMeta = SKILL_META[ent.skill || 'dash'] || SKILL_META.dash;
  const label = `${sMeta.icon} ${ent.nickname || 'Player'}`;
  const textWidth = ctx.measureText(label).width;
  const boxW = textWidth + 20;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
  ctx.strokeStyle = isTeamA ? '#ef4444' : '#3b82f6';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(ent.x - boxW / 2, nameY - 16, boxW, 26, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = isMe ? '#facc15' : '#ffffff';
  ctx.fillText(label, ent.x, nameY + 2);

  // 닉네임 캡슐 바로 아래에 스킬 쿨타임 바 표시 (10초 쿨타임)
  const cd = ent.skillCooldown || 0;
  const ratio = Math.max(0, Math.min(1, 1 - cd / PLAYER_CFG.SKILL_COOLDOWN));
  const barW = Math.max(64, boxW - 8);
  const barX = ent.x - barW / 2;
  const barY = nameY + 13;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.fillRect(barX, barY, barW, 6);
  ctx.fillStyle = ratio >= 1 ? sMeta.color : '#64748b';
  ctx.fillRect(barX, barY, barW * ratio, 6);

  if (isMe) {
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.moveTo(ent.x, nameY - 20);
    ctx.lineTo(ent.x - 8, nameY - 32);
    ctx.lineTo(ent.x + 8, nameY - 32);
    ctx.closePath();
    ctx.fill();
  }

  // 4) 머리 위 감정표현(Emote) 말풍선 렌더링 (1: 😂, 2: ✌️, 3: 😢, 4: 😝)
  if (ent.emote && (ent.emoteTimer || 0) > 0) {
    const rem = ent.emoteTimer;
    // 등장할 때 통통 튀는 팝업 스케일 & 사라질 때 페이드아웃
    const age = EMOTE_DURATION - rem;
    const popScale = age < 0.16 ? (0.4 + (age / 0.16) * 0.75) : (age < 0.26 ? 1.15 - ((age - 0.16) / 0.1) * 0.15 : 1.0);
    const alpha = rem < 0.35 ? Math.max(0, rem / 0.35) : 1.0;
    const floatOffset = Math.sin(performance.now() * 0.01) * 4;
    const bubbleX = ent.x;
    const bubbleY = nameY - 68 + floatOffset;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(bubbleX, bubbleY);
    ctx.scale(popScale, popScale);

    // 말풍선 본체
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.roundRect(-34, -32, 68, 58, 18);
    ctx.fill();
    ctx.stroke();

    // 말풍선 아래쪽 꼬리
    ctx.beginPath();
    ctx.moveTo(-8, 25);
    ctx.lineTo(0, 36);
    ctx.lineTo(8, 25);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 꼬리 경계선 덮기
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-7, 22, 14, 5);

    // 이모지 그리기
    ctx.font = '36px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ent.emote, 0, -2);

    ctx.restore();
  }

  ctx.restore();
}

// 4. 축구공 그리기 (아이템 박스 거대공/미니볼 크기 변화 반영)
function drawSoccerBall(ball) {
  const r = ball.radius || BALL_CFG.R;

  ctx.save();

  // 공에 파이어샷 / 아이스볼 이펙트가 묻어있을 때 오라 & 파티클 생성
  if (ball.effect === 'fire') {
    if (Math.random() < 0.75) {
      spawnHitParticles(ball.x, ball.y, Math.random() < 0.5 ? '#f97316' : '#facc15', 1);
    }
    ctx.save();
    const fg = ctx.createRadialGradient(ball.x, ball.y, r * 0.4, ball.x, ball.y, r + 20);
    fg.addColorStop(0, 'rgba(250, 204, 21, 0.85)');
    fg.addColorStop(0.6, 'rgba(249, 115, 22, 0.65)');
    fg.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r + 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  } else if (ball.effect === 'ice') {
    if (Math.random() < 0.65) {
      spawnHitParticles(ball.x, ball.y, '#38bdf8', 1);
    }
    ctx.save();
    const ig = ctx.createRadialGradient(ball.x, ball.y, r * 0.4, ball.x, ball.y, r + 18);
    ig.addColorStop(0, 'rgba(224, 242, 254, 0.85)');
    ig.addColorStop(0.6, 'rgba(56, 189, 248, 0.65)');
    ig.addColorStop(1, 'rgba(2, 132, 199, 0)');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r + 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const shadowScale = Math.max(0.25, 1 - (FIELD.GROUND_Y - r - ball.y) / 600);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.beginPath();
  ctx.ellipse(ball.x, FIELD.GROUND_Y + 5, r * shadowScale, 8 * shadowScale, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(ball.x, ball.y);
  ctx.rotate(ball.angle);

  const ballGrad = ctx.createRadialGradient(-7, -7, 4, 0, 0, r);
  ballGrad.addColorStop(0, '#ffffff');
  ballGrad.addColorStop(0.85, '#f1f5f9');
  ballGrad.addColorStop(1, '#cbd5e1');

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = ballGrad;
  ctx.fill();
  ctx.clip();

  ctx.fillStyle = '#1e293b';
  drawPolygon(0, 0, 10, 5);
  ctx.fill();

  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 5; i++) {
    const ang = (i * Math.PI * 2) / 5 - Math.PI / 2;
    const px = Math.cos(ang) * (r * 0.85);
    const py = Math.sin(ang) * (r * 0.85);

    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * 9, Math.sin(ang) * 9);
    ctx.lineTo(px, py);
    ctx.stroke();

    drawPolygon(px, py, 10, 5, ang);
    ctx.fill();
  }

  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, r - 1.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawPolygon(cx, cy, radius, sides, rotOffset = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < sides; i++) {
    const a = rotOffset + (i * Math.PI * 2) / sides;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// 5. 중앙 대형 알림 배너 렌더링
function drawBanner(dt) {
  if (bannerAnnouncement.timer <= 0) return;
  bannerAnnouncement.timer -= dt;

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
  ctx.fillRect(0, FIELD.HEIGHT / 2 - 105, FIELD.WIDTH, 200);

  ctx.font = '900 105px "Pretendard", "Malgun Gothic", sans-serif';
  ctx.lineWidth = 14;
  ctx.strokeStyle = '#0f172a';
  ctx.strokeText(bannerAnnouncement.text, FIELD.WIDTH / 2, FIELD.HEIGHT / 2 - 18);
  ctx.fillStyle = bannerAnnouncement.color;
  ctx.fillText(bannerAnnouncement.text, FIELD.WIDTH / 2, FIELD.HEIGHT / 2 - 18);

  if (bannerAnnouncement.subText) {
    ctx.font = '800 34px "Pretendard", "Malgun Gothic", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(bannerAnnouncement.subText, FIELD.WIDTH / 2, FIELD.HEIGHT / 2 + 56);
  }

  ctx.restore();
}

// ==================== 메인 렌더링 루프 (requestAnimationFrame) ====================
let lastFrameTime = performance.now();

function renderLoop(now) {
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  drawStadium();
  drawItemBoxesAndShields();

  if (latestServerState) {
    const srvBall = latestServerState.ball;
    const ballDist = Math.hypot(srvBall.x - renderBall.x, srvBall.y - renderBall.y);
    if (ballDist > 280) {
      renderBall.x = srvBall.x;
      renderBall.y = srvBall.y;
    } else {
      renderBall.x += (srvBall.x - renderBall.x) * 0.42;
      renderBall.y += (srvBall.y - renderBall.y) * 0.42;
    }
    renderBall.angle = srvBall.angle;
    renderBall.radius = srvBall.radius || BALL_CFG.R;
    renderBall.effect = srvBall.effect || null;

    for (const srvEnt of latestServerState.entities) {
      if (srvEnt.slotIndex === mySlotIndex && !srvEnt.isBot && localPredictedPlayer) {
        drawCharacter(localPredictedPlayer, true);
      } else {
        const rEnt = renderEntities.get(srvEnt.slotIndex) || srvEnt;
        if (rEnt.targetX !== undefined) {
          rEnt.x += (rEnt.targetX - rEnt.x) * 0.35;
          rEnt.y += (rEnt.targetY - rEnt.y) * 0.35;
        }
        drawCharacter(rEnt, false);
      }
    }

    drawSoccerBall(renderBall);
  } else {
    drawSoccerBall(renderBall);
  }

  drawGoals();
  drawWeatherEffects(dt);

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 750 * dt;
    p.alpha -= dt * 2.2;
    if (p.alpha <= 0) {
      particles.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = Math.max(0, p.alpha);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawBanner(dt);

  requestAnimationFrame(renderLoop);
}

requestAnimationFrame(renderLoop);
