/**
 * 온라인 멀티플레이 헤드 사커 (Head Soccer) 서버
 * - 1vs1, 2vs2, 3vs3 모드 설정 지원 (팀당 1~3명, 최대 6명 동시 플레이)
 * - 확장된 대형 와이드 경기장 (1920 x 1080, 16:9 비율)
 * - 서버 권위(Server-authoritative) 물리 연산 (60Hz 고정 타임스텝)
 * - 방(Lobby) 관리, 팀 슬롯 선택, AI 봇 대체, 10초 재접속 유예
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// 정적 파일 서빙 (public 폴더)
app.use(express.static(path.join(__dirname, 'public')));

// ==================== 물리 및 확장된 경기장 상수 ====================
const TICK_RATE = 60;
const DT = 1 / TICK_RATE;

// 기존(1280x720) 대비 1.5배 넓어진 대형 경기장 (1920x1080)
const FIELD = {
  WIDTH: 1920,
  HEIGHT: 1080,
  GROUND_Y: 930,          // 잔디 바닥 Y 좌표
  CEILING_Y: 50,          // 천장 Y 좌표
  GOAL_WIDTH: 125,        // 골대 깊이 (좌우 끝에서 안쪽으로)
  GOAL_HEIGHT: 290,       // 골대 높이 (바닥에서 위로)
  GOAL_TOP_Y: 930 - 290,  // 크로스바 Y 좌표 (640)
  CROSSBAR_R: 12          // 크로스바 원형 충돌 반지름
};

const PLAYER_CFG = {
  HEAD_R: 34,             // 머리 반지름
  SPEED: 460,             // 넓어진 경기장에 맞춘 좌우 이동 속도 (px/s)
  JUMP_VY: -780,          // 점프 초기 속도 (px/s)
  GRAVITY: 1850,          // 중력 가속도 (px/s^2)
  KICK_DURATION: 0.28,    // 킥 애니메이션 지속 시간 (초)
  KICK_COOLDOWN: 0.26,    // 킥 쿨타임 (초)
  FOOT_R: 18,             // 발 충돌 반지름
  FOOT_DIST: 52,          // 머리 중심으로부터 발까지의 거리
  STUN_DURATION: 1.25,    // 상대 머리를 밟았을 때 스턴 지속 시간 (초)
  SKILL_COOLDOWN: 10.0,   // 액티브 스킬 쿨타임 (10초)
  DASH_DURATION: 0.24,    // 대시 지속 시간 (초)
  DASH_SPEED: 1320,       // 대시 돌진 속도 (px/s)
  FIRE_BUFF_TIME: 5.0,    // 파이어샷 버프 유지 시간 (초)
  FREEZE_DURATION: 1.8,   // 빙결 지속 시간 (초)
  GIANT_DURATION: 2.0,    // 거대화 지속 시간 (2초)
  GIANT_SCALE: 2.0        // 거대화 크기 배율 (2배)
};

const SKILL_TYPES = ['dash', 'fire', 'freeze', 'giant'];
const EMOTE_LIST = ['😂', '✌️', '😢', '😝'];
const EMOTE_DURATION = 2.2; // 머리 위 감정표현 말풍선 표시 시간 (초)

// 경기장 테마별 물리 계수 설정
const THEMES = {
  grass: {
    playerAccel: 1.0,       // 즉각 반응
    playerGravityMul: 1.0,
    jumpMul: 1.0,
    ballGravityMul: 1.0,
    groundFriction: 0.986
  },
  ice: {
    playerAccel: 0.065,     // 얼음판 위 미끄러지는 관성
    playerGravityMul: 1.0,
    jumpMul: 1.0,
    ballGravityMul: 1.0,
    groundFriction: 0.996   // 공이 잘 멈추지 않고 미끄러짐
  },
  space: {
    playerAccel: 0.35,
    playerGravityMul: 0.58, // 우주 저중력 (높고 길게 체공)
    jumpMul: 0.88,
    ballGravityMul: 0.55,   // 공도 저중력으로 둥실둥실 뜸
    groundFriction: 0.990
  }
};

// 공중 랜덤 아이템 박스 설정
const ITEM_TYPES = [
  { type: 'giant_ball', name: '거대 축구공!', color: '#f97316' },
  { type: 'mini_ball', name: '초소형 탱탱볼!', color: '#facc15' },
  { type: 'shield', name: '우리팀 골대 방어막 (7초)!', color: '#38bdf8' },
  { type: 'speed_up', name: '스피드 부스트 (7초)!', color: '#4ade80' },
  { type: 'enemy_freeze', name: '상대 전원 빙결 번개!', color: '#a855f7' }
];

const BALL_CFG = {
  R: 28,                  // 공 반지름
  GRAVITY: 1320,          // 공 중력 가속도
  RESTITUTION: 0.77,      // 탄성(반발 계수) 0.7~0.8
  AIR_DRAG: 0.9965,       // 공기 저항 (매 틱 곱셈)
  GROUND_FRICTION: 0.986, // 바닥 구름 저항
  MAX_SPEED: 1650         // 넓어진 구장을 위한 최대 속도 제한
};

const BOT_NAMES = ['AI 태풍', 'AI 번개', 'AI 폭풍', 'AI 질풍', 'AI 혜성', 'AI 태양'];

// 팀 인원수(teamSize: 1 | 2 | 3)에 따른 슬롯별 스폰 위치 반환
// 앞쪽 절반(0 ~ teamSize-1)은 A팀(왼쪽), 뒤쪽 절반(teamSize ~ 2*teamSize-1)은 B팀(오른쪽)
function getSpawnPositions(teamSize) {
  if (teamSize === 1) {
    return [
      { x: 480, facing: 1, role: 'all' },
      { x: FIELD.WIDTH - 480, facing: -1, role: 'all' }
    ];
  }
  if (teamSize === 2) {
    return [
      { x: 320, facing: 1, role: 'def' },
      { x: 660, facing: 1, role: 'atk' },
      { x: FIELD.WIDTH - 660, facing: -1, role: 'atk' },
      { x: FIELD.WIDTH - 320, facing: -1, role: 'def' }
    ];
  }
  // 3대3 (수비 / 미드필더 / 공격수)
  return [
    { x: 260, facing: 1, role: 'def' },
    { x: 520, facing: 1, role: 'mid' },
    { x: 780, facing: 1, role: 'atk' },
    { x: FIELD.WIDTH - 780, facing: -1, role: 'atk' },
    { x: FIELD.WIDTH - 520, facing: -1, role: 'mid' },
    { x: FIELD.WIDTH - 260, facing: -1, role: 'def' }
  ];
}

// 방 저장소 (roomCode -> Room 객체)
const rooms = new Map();

// 랜덤 4자리 방 코드 생성
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
  } while (rooms.has(code));
  return code;
}

// 플레이어(또는 봇) 엔티티 초기 상태 생성
function createEntity(slotIndex, teamSize, info) {
  const spawns = getSpawnPositions(teamSize);
  const spawn = spawns[slotIndex] || { x: FIELD.WIDTH / 2, facing: 1, role: 'mid' };
  const team = slotIndex < teamSize ? 'A' : 'B';

  return {
    slotIndex,
    team,
    role: spawn.role,
    id: info.id,
    playerToken: info.playerToken || null,
    nickname: info.nickname,
    isBot: !!info.isBot,
    ready: !!info.ready,
    skill: SKILL_TYPES.includes(info.skill) ? info.skill : 'dash',
    disconnectedAt: null,
    x: spawn.x,
    y: FIELD.GROUND_Y - PLAYER_CFG.HEAD_R,
    vx: 0,
    vy: 0,
    facing: spawn.facing,
    onGround: true,
    kickTimer: 0,
    kickCooldown: 0,
    stunTimer: 0,
    freezeTimer: 0,
    skillCooldown: 0,
    dashTimer: 0,
    fireChargeTimer: 0,
    giantTimer: 0,
    speedBoostTimer: 0,
    emote: null,
    emoteTimer: 0,
    input: { left: false, right: false, jump: false, kick: false, skill: false, seq: 0 },
    lastProcessedSeq: 0
  };
}

// 공 초기 상태 생성 (biasTeam: 실점한 팀 쪽으로 살짝 기울어 시작)
function createBall(biasTeam = null) {
  let offsetX = 0;
  let vx = 0;
  if (biasTeam === 'A') {
    offsetX = -70;
    vx = -110;
  } else if (biasTeam === 'B') {
    offsetX = 70;
    vx = 110;
  }
  return {
    x: FIELD.WIDTH / 2 + offsetX,
    y: 380,
    vx,
    vy: 0,
    angle: 0,
    stuckTimer: 0,
    effect: null,      // 'fire' | 'ice' | null
    effectTeam: null,  // 스킬을 입힌 팀 ('A' | 'B')
    effectTimer: 0,
    radius: BALL_CFG.R,
    sizeTimer: 0,
    lastTouchTeam: null,
    lastTouchSlot: -1
  };
}

// 새 방 객체 생성
function createRoom(hostSocketId, hostToken, hostName, settings = {}) {
  const code = generateRoomCode();
  const teamSize = [1, 2, 3].includes(Number(settings.teamSize)) ? Number(settings.teamSize) : 2;
  const totalSlots = teamSize * 2;

  const room = {
    code,
    hostToken,
    state: 'lobby', // 'lobby' | 'countdown' | 'playing' | 'goal' | 'gameover'
    settings: {
      teamSize, // 1 (1v1), 2 (2v2), 3 (3v3)
      matchDuration: Number(settings.matchDuration) || 120,
      teamAName: (settings.teamAName || 'Korea').slice(0, 12),
      teamBName: (settings.teamBName || 'Brazil').slice(0, 12),
      fillWithBots: settings.fillWithBots !== undefined ? !!settings.fillWithBots : true,
      theme: ['grass', 'ice', 'space'].includes(settings.theme) ? settings.theme : 'grass',
      weather: ['clear', 'rain', 'snow', 'wind'].includes(settings.weather) ? settings.weather : 'clear',
      itemsEnabled: settings.itemsEnabled !== undefined ? !!settings.itemsEnabled : true
    },
    slots: new Array(totalSlots).fill(null),
    scores: { A: 0, B: 0 },
    timeRemaining: Number(settings.matchDuration) || 120,
    isGoldenGoal: false,
    countdownTimer: 0,
    goalResetTimer: 0,
    lastScorerTeam: null,
    lastConcededTeam: null,
    winner: null,
    entities: [],
    ball: createBall(),
    itemBoxes: [],
    itemSpawnTimer: 6.5,
    goalShields: { A: 0, B: 0 },
    windDir: 1,
    windTimer: 8.0,
    tickCount: 0
  };

  // 방장을 0번 슬롯(A팀 1번)에 배치
  room.slots[0] = {
    id: hostSocketId,
    playerToken: hostToken,
    nickname: hostName,
    isBot: false,
    ready: false,
    skill: SKILL_TYPES.includes(settings.skill) ? settings.skill : 'dash',
    disconnectedAt: null
  };

  rooms.set(code, room);
  return room;
}

// 모드(1v1, 2v2, 3v3) 변경 시 기존 플레이어를 유지하며 슬롯 배열 재구성
function resizeRoomSlots(room, newTeamSize) {
  const oldTeamSize = room.settings.teamSize;
  if (oldTeamSize === newTeamSize) return;

  const oldTeamA = room.slots.slice(0, oldTeamSize).filter(Boolean);
  const oldTeamB = room.slots.slice(oldTeamSize, oldTeamSize * 2).filter(Boolean);

  const newTotal = newTeamSize * 2;
  const nextSlots = new Array(newTotal).fill(null);
  const overflowHumans = [];

  // A팀 플레이어 재배치 (인간 우선)
  const sortedA = [...oldTeamA.filter(s => !s.isBot), ...oldTeamA.filter(s => s.isBot)];
  for (const s of sortedA) {
    const idx = nextSlots.findIndex((val, i) => i < newTeamSize && val === null);
    if (idx !== -1) {
      if (!s.isBot) s.ready = false;
      nextSlots[idx] = s;
    } else if (!s.isBot) {
      overflowHumans.push(s);
    }
  }

  // B팀 플레이어 재배치 (인간 우선)
  const sortedB = [...oldTeamB.filter(s => !s.isBot), ...oldTeamB.filter(s => s.isBot)];
  for (const s of sortedB) {
    const idx = nextSlots.findIndex((val, i) => i >= newTeamSize && i < newTotal && val === null);
    if (idx !== -1) {
      if (!s.isBot) s.ready = false;
      nextSlots[idx] = s;
    } else if (!s.isBot) {
      overflowHumans.push(s);
    }
  }

  // 만약 한쪽 팀에서 넘친 인간 플레이어가 있다면 반대편 빈 슬롯에 배치
  for (const h of overflowHumans) {
    const emptyIdx = nextSlots.findIndex(val => val === null);
    if (emptyIdx !== -1) {
      h.ready = false;
      nextSlots[emptyIdx] = h;
    }
  }

  room.settings.teamSize = newTeamSize;
  room.slots = nextSlots;
}

// 로비 상태를 방 안의 모든 클라이언트에게 전송
function broadcastLobby(room) {
  const teamSize = room.settings.teamSize;
  io.to(room.code).emit('lobbyUpdate', {
    code: room.code,
    hostToken: room.hostToken,
    state: room.state,
    settings: room.settings,
    slots: room.slots.map((s, idx) => s ? {
      slotIndex: idx,
      team: idx < teamSize ? 'A' : 'B',
      nickname: s.nickname,
      isBot: s.isBot,
      ready: s.ready,
      skill: s.skill || 'dash',
      playerToken: s.playerToken,
      disconnected: !!s.disconnectedAt
    } : null)
  });
}

// 모든 슬롯이 준비 완료되었는지 확인하고 카운트다운 시작 체크
function checkStartConditions(room) {
  if (room.state !== 'lobby') return;

  const humanSlots = room.slots.filter(s => s && !s.isBot);
  if (humanSlots.length === 0) return;

  // 접속 중인 모든 인간 플레이어가 Ready를 눌렀는지 검사
  const allHumansReady = humanSlots.every(s => s.ready);
  if (!allHumansReady) return;

  const totalSlots = room.settings.teamSize * 2;
  const filledCount = room.slots.filter(s => s !== null).length;

  // 빈자리를 AI 봇으로 채우는 옵션이 켜져 있거나 모든 슬롯이 찼을 때 시작
  if (filledCount === totalSlots || room.settings.fillWithBots) {
    startCountdown(room);
  }
}

// 3, 2, 1 카운트다운 및 게임 초기화 시작
function startCountdown(room) {
  const teamSize = room.settings.teamSize;
  const totalSlots = teamSize * 2;

  if (room.settings.fillWithBots) {
    for (let i = 0; i < totalSlots; i++) {
      if (!room.slots[i]) {
        room.slots[i] = {
          id: `bot_${i}`,
          playerToken: `bot_${i}`,
          nickname: BOT_NAMES[i % BOT_NAMES.length],
          isBot: true,
          ready: true,
          skill: SKILL_TYPES[i % SKILL_TYPES.length],
          disconnectedAt: null
        };
      }
    }
  }

  room.state = 'countdown';
  room.countdownTimer = 3.0;
  room.scores = { A: 0, B: 0 };
  room.timeRemaining = room.settings.matchDuration;
  room.isGoldenGoal = false;
  room.winner = null;
  room.lastScorerTeam = null;
  room.lastConcededTeam = null;

  // 슬롯 정보를 바탕으로 물리 엔티티 생성
  room.entities = [];
  for (let i = 0; i < totalSlots; i++) {
    if (room.slots[i]) {
      room.entities.push(createEntity(i, teamSize, room.slots[i]));
    }
  }
  room.ball = createBall(null);
  room.itemBoxes = [];
  room.itemSpawnTimer = 6.0;
  room.goalShields = { A: 0, B: 0 };
  room.windDir = Math.random() < 0.5 ? -1 : 1;
  room.windTimer = 8.0;

  broadcastLobby(room);
  io.to(room.code).emit('matchStart', {
    settings: room.settings,
    countdown: 3
  });
}

// 골 이후 또는 센터 리셋 시 선수와 공을 원위치로 재배치
function resetPositions(room, biasTeam = null) {
  const spawns = getSpawnPositions(room.settings.teamSize);
  for (const ent of room.entities) {
    const spawn = spawns[ent.slotIndex] || { x: FIELD.WIDTH / 2, facing: 1 };
    ent.x = spawn.x;
    ent.y = FIELD.GROUND_Y - PLAYER_CFG.HEAD_R;
    ent.vx = 0;
    ent.vy = 0;
    ent.facing = spawn.facing;
    ent.onGround = true;
    ent.kickTimer = 0;
    ent.kickCooldown = 0;
    ent.stunTimer = 0;
    ent.freezeTimer = 0;
    ent.dashTimer = 0;
    ent.fireChargeTimer = 0;
    ent.giantTimer = 0;
    ent.speedBoostTimer = 0;
  }
  room.ball = createBall(biasTeam);
  room.itemBoxes = [];
  room.goalShields = { A: 0, B: 0 };
}

// ==================== AI 봇 의사결정 로직 (1v1 / 2v2 / 3v3 역할 분담) ====================
function updateBotAI(room, ent) {
  const ball = room.ball;
  const isTeamA = ent.team === 'A';
  const role = ent.role || 'mid'; // 'all' | 'def' | 'mid' | 'atk'

  const input = { left: false, right: false, jump: false, kick: false };

  // 역할별 기본 홈 포지션 X 좌표 설정
  let homeX = FIELD.WIDTH / 2;
  if (isTeamA) {
    if (role === 'def') homeX = 320;
    else if (role === 'mid') homeX = 680;
    else if (role === 'atk') homeX = 960;
    else homeX = 560; // 1v1 올라운더
  } else {
    if (role === 'def') homeX = FIELD.WIDTH - 320;
    else if (role === 'mid') homeX = FIELD.WIDTH - 680;
    else if (role === 'atk') homeX = FIELD.WIDTH - 960;
    else homeX = FIELD.WIDTH - 560; // 1v1 올라운더
  }

  // 역할별 활동 반경 및 공 추적 조건
  let shouldChase = true;
  if (role === 'def') {
    shouldChase = isTeamA ? (ball.x < FIELD.WIDTH * 0.56) : (ball.x > FIELD.WIDTH * 0.44);
  } else if (role === 'mid') {
    shouldChase = isTeamA ? (ball.x < FIELD.WIDTH * 0.78) : (ball.x > FIELD.WIDTH * 0.22);
  }

  let targetX = homeX;
  if (shouldChase) {
    // 공을 상대 골대 방향으로 차기 위해 공의 살짝 뒤쪽 위치로 접근
    const behindOffset = isTeamA ? -32 : 32;
    targetX = ball.x + behindOffset;
  }

  // 포지션별 최대 전진/후퇴 라인 제한 (3대3에서 봇들이 한곳에 뭉치는 현상 방지)
  if (role === 'def') {
    if (isTeamA) targetX = Math.min(targetX, FIELD.WIDTH * 0.52);
    else targetX = Math.max(targetX, FIELD.WIDTH * 0.48);
  } else if (role === 'atk') {
    if (isTeamA) targetX = Math.max(targetX, FIELD.WIDTH * 0.28);
    else targetX = Math.min(targetX, FIELD.WIDTH * 0.72);
  }

  // 목표 X 좌표로 이동
  if (Math.abs(ent.x - targetX) > 18) {
    if (ent.x < targetX) input.right = true;
    else input.left = true;
  }

  // 공과의 거리 계산
  const dx = ball.x - ent.x;
  const dy = ball.y - ent.y;
  const dist = Math.hypot(dx, dy);

  // 공이 머리 위쪽에 가까우면 점프 헤딩 시도
  if (Math.abs(dx) < 95 && ball.y < ent.y - 30 && ball.y > ent.y - 270 && ent.onGround) {
    input.jump = true;
  }

  // 공이 사거리 내에 있고 상대 골대 방향에 있으면 킥 시도
  const ballInFront = isTeamA ? (dx > -18 && dx < 100) : (dx < 18 && dx > -100);
  if (dist < 100 && ballInFront && ent.kickCooldown <= 0) {
    input.kick = true;
  }

  // AI 봇 스킬 사용 판단
  if ((ent.skillCooldown || 0) <= 0) {
    if (ent.skill === 'dash' && Math.abs(dx) > 140 && Math.abs(dx) < 420 && ((isTeamA && dx > 0) || (!isTeamA && dx < 0))) {
      input.skill = true;
    } else if (ent.skill === 'fire' && dist < 170) {
      input.skill = true;
    } else if (ent.skill === 'freeze' && dist < 240) {
      input.skill = true;
    } else if (ent.skill === 'giant' && dist < 220) {
      input.skill = true;
    }
  }

  ent.input = input;
}

// ==================== 물리 엔진 (60Hz 고정 타임스텝) ====================

// 거대화 여부를 반영한 플레이어 스케일 / 머리 반지름 헬퍼
function getEntityScale(ent) {
  return (ent.giantTimer || 0) > 0 ? PLAYER_CFG.GIANT_SCALE : 1.0;
}

function getEntityHeadR(ent) {
  return PLAYER_CFG.HEAD_R * getEntityScale(ent);
}

// 현재 킥 상태에 따른 발(Foot) 중심 좌표 계산
function getFootCenter(ent) {
  const scale = getEntityScale(ent);
  let swingProgress = 0;
  if (ent.kickTimer > 0) {
    const norm = 1 - (ent.kickTimer / PLAYER_CFG.KICK_DURATION);
    swingProgress = Math.sin(norm * Math.PI);
  }
  // 평소에는 발이 머리 아래 앞쪽에 나와 있고, 킥 시 앞쪽 위로 크게 원호를 그리며 차올림
  const baseAngle = Math.PI / 2 - ent.facing * 0.28;
  const swingAngle = baseAngle - ent.facing * (swingProgress * 1.45);
  const reach = (PLAYER_CFG.FOOT_DIST + swingProgress * 26) * scale;

  return {
    x: ent.x + Math.cos(swingAngle) * reach,
    y: ent.y + Math.sin(swingAngle) * reach,
    r: PLAYER_CFG.FOOT_R * scale,
    isKicking: ent.kickTimer > 0,
    swingProgress
  };
}

// 액티브 스킬 발동 처리 (쿨타임 10초, E키 발동)
function triggerPlayerSkill(room, ent, events) {
  if ((ent.stunTimer || 0) > 0 || (ent.freezeTimer || 0) > 0) return false;
  if ((ent.skillCooldown || 0) > 0) return false;

  ent.skillCooldown = PLAYER_CFG.SKILL_COOLDOWN;

  if (ent.skill === 'dash') {
    // 1. 순간 가속 대시: 바라보는 방향으로 초고속 돌진
    ent.dashTimer = PLAYER_CFG.DASH_DURATION;
    ent.vy = Math.min(ent.vy, -80);
    if (events) {
      events.push({ type: 'skill', skill: 'dash', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
    }
  } else if (ent.skill === 'fire') {
    // 2. 파이어 샷: 5초간 불꽃 오라 충전 (다음 킥/헤딩 시 초고속 화염 슛 발사)
    ent.fireChargeTimer = PLAYER_CFG.FIRE_BUFF_TIME;
    if (events) {
      events.push({ type: 'skill', skill: 'fire', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
    }
  } else if (ent.skill === 'freeze') {
    // 3. 아이스 볼 / 빙결: 주변 상대 즉시 빙결 + 공이 근처에 있으면 공에 빙결 마법 부여
    const FREEZE_RANGE = 250;
    for (const other of room.entities) {
      if (other.team !== ent.team) {
        const d = Math.hypot(other.x - ent.x, other.y - ent.y);
        if (d <= FREEZE_RANGE) {
          other.freezeTimer = PLAYER_CFG.FREEZE_DURATION;
          other.kickTimer = 0;
          other.dashTimer = 0;
          other.vx = 0;
        }
      }
    }
    const ballDist = Math.hypot(room.ball.x - ent.x, room.ball.y - ent.y);
    if (ballDist <= FREEZE_RANGE + 50) {
      room.ball.effect = 'ice';
      room.ball.effectTeam = ent.team;
      room.ball.effectTimer = 4.0;
    }
    if (events) {
      events.push({ type: 'skill', skill: 'freeze', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
    }
  } else if (ent.skill === 'giant') {
    // 4. 거대화(Giant): 2초 동안 캐릭터 크기가 2배로 거대해져 골문을 막고 강력한 파워 발휘
    ent.giantTimer = PLAYER_CFG.GIANT_DURATION;
    const floorY = FIELD.GROUND_Y - getEntityHeadR(ent);
    if (ent.y > floorY) ent.y = floorY;
    if (events) {
      events.push({ type: 'skill', skill: 'giant', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
    }
  }
  return true;
}

// 플레이어 1명 이동/점프/킥/스킬 업데이트 (테마별 마찰/중력 및 스피드 부스트 적용)
function updateEntityPhysics(room, ent, events) {
  const themeCfg = THEMES[room.settings.theme] || THEMES.grass;

  // 상태이상 및 스킬 타이머 감소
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

  const isDisabled = ent.stunTimer > 0 || ent.freezeTimer > 0;

  // 스킬 키(E) 입력 시 발동
  if (!isDisabled && ent.input.skill) {
    triggerPlayerSkill(room, ent, events);
  }

  let moveDir = 0;
  if (!isDisabled) {
    if (ent.input.left) moveDir -= 1;
    if (ent.input.right) moveDir += 1;
  }

  const speedMul = (ent.speedBoostTimer || 0) > 0 ? 1.42 : 1.0;

  if (ent.dashTimer > 0 && !isDisabled) {
    if (moveDir !== 0) ent.facing = moveDir;
    ent.vx = ent.facing * PLAYER_CFG.DASH_SPEED;
  } else {
    const targetVx = moveDir * PLAYER_CFG.SPEED * speedMul;
    if (themeCfg.playerAccel >= 1.0) {
      ent.vx = targetVx;
    } else {
      // 얼음 구장 / 우주 구장 관성 이동
      ent.vx += (targetVx - ent.vx) * themeCfg.playerAccel;
      if (Math.abs(ent.vx) < 5 && moveDir === 0) ent.vx = 0;
    }
    if (moveDir !== 0) {
      ent.facing = moveDir;
    }
  }

  // 점프 (스턴/빙결 중에는 불가)
  if (!isDisabled && ent.input.jump && ent.onGround) {
    ent.vy = PLAYER_CFG.JUMP_VY * themeCfg.jumpMul;
    ent.onGround = false;
  }

  // 킥 쿨타임 및 킥 타이머
  if (ent.kickCooldown > 0) ent.kickCooldown = Math.max(0, ent.kickCooldown - DT);
  if (ent.kickTimer > 0) ent.kickTimer = Math.max(0, ent.kickTimer - DT);

  // 공이 있든 없든 스페이스바를 누르면 언제나 즉시 킥 스윙 모션 발동 (스턴/빙결 중에는 불가)
  if (!isDisabled && ent.input.kick && ent.kickCooldown <= 0 && ent.kickTimer <= 0) {
    ent.kickTimer = PLAYER_CFG.KICK_DURATION;
    ent.kickCooldown = PLAYER_CFG.KICK_COOLDOWN;
    if (events) {
      events.push({ type: 'swing', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
    }
  }

  // 테마별 중력 적용
  ent.vy += PLAYER_CFG.GRAVITY * themeCfg.playerGravityMul * DT;

  // 위치 적분
  ent.x += ent.vx * DT;
  ent.y += ent.vy * DT;

  // 바닥 충돌 (거대화 반지름 반영)
  const headR = getEntityHeadR(ent);
  const floorY = FIELD.GROUND_Y - headR;
  if (ent.y >= floorY) {
    ent.y = floorY;
    ent.vy = 0;
    ent.onGround = true;
  }

  // 좌우 경기장 벽 제한
  const minX = headR + 12;
  const maxX = FIELD.WIDTH - headR - 12;
  if (ent.x < minX) ent.x = minX;
  if (ent.x > maxX) ent.x = maxX;
}

// 플레이어 간 충돌 처리 (서로 밀어내되 통과하지 않음 + 위에서 상대 머리를 밟으면 스턴!)
function resolvePlayerCollisions(entities, events) {
  for (let i = 0; i < entities.length; i++) {
    for (let j = i + 1; j < entities.length; j++) {
      const a = entities[i];
      const b = entities[j];
      const rA = getEntityHeadR(a);
      const rB = getEntityHeadR(b);
      const minDist = rA + rB;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let dist = Math.hypot(dx, dy);

      if (dist < minDist) {
        if (dist < 0.001) {
          dx = a.slotIndex < b.slotIndex ? -1 : 1;
          dy = 0;
          dist = 1;
        }
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        // 밟기(Stomp) 판정 및 대시 몸통 박치기 판정
        if (a.team !== b.team) {
          // 1) 대시 중인 선수가 상대와 부딪히면 강하게 날려버리고 짧은 스턴 부여
          if ((a.dashTimer || 0) > 0 && (b.dashTimer || 0) <= 0) {
            b.vx = a.facing * 920;
            b.vy = -420;
            b.onGround = false;
            b.stunTimer = Math.max(b.stunTimer || 0, 0.75);
            if (events) events.push({ type: 'stomp', x: b.x, y: b.y });
          } else if ((b.dashTimer || 0) > 0 && (a.dashTimer || 0) <= 0) {
            a.vx = b.facing * 920;
            a.vy = -420;
            a.onGround = false;
            a.stunTimer = Math.max(a.stunTimer || 0, 0.75);
            if (events) events.push({ type: 'stomp', x: a.x, y: a.y });
          }
          // 2) 위에서 상대 머리를 밟으면 스턴!
          else if (ny > 0.55 && a.vy > 80 && (b.stunTimer || 0) <= 0.2) {
            b.stunTimer = PLAYER_CFG.STUN_DURATION;
            b.kickTimer = 0;
            a.vy = PLAYER_CFG.JUMP_VY * 0.72; // 밟은 플레이어는 위로 통! 튀어오름
            a.onGround = false;
            if (events) {
              events.push({ type: 'stomp', x: b.x, y: b.y - rB });
            }
          }
          // b가 위(y가 작음), a가 아래(y가 큼)인 경우
          else if (ny < -0.55 && b.vy > 80 && (a.stunTimer || 0) <= 0.2) {
            a.stunTimer = PLAYER_CFG.STUN_DURATION;
            a.kickTimer = 0;
            b.vy = PLAYER_CFG.JUMP_VY * 0.72;
            b.onGround = false;
            if (events) {
              events.push({ type: 'stomp', x: a.x, y: a.y - rA });
            }
          }
        }

        a.x -= nx * (overlap * 0.5);
        a.y -= ny * (overlap * 0.5);
        b.x += nx * (overlap * 0.5);
        b.y += ny * (overlap * 0.5);

        const floorYA = FIELD.GROUND_Y - rA;
        const floorYB = FIELD.GROUND_Y - rB;
        if (a.y > floorYA) { a.y = floorYA; a.onGround = true; }
        if (b.y > floorYB) { b.y = floorYB; b.onGround = true; }

        a.x = Math.max(rA + 12, Math.min(FIELD.WIDTH - rA - 12, a.x));
        b.x = Math.max(rB + 12, Math.min(FIELD.WIDTH - rB - 12, b.x));
      }
    }
  }
}

// 공과 크로스바(원형 포스트) 충돌 처리
function collideBallWithPost(ball, postX, postY, postR, events) {
  const ballR = ball.radius || BALL_CFG.R;
  const dx = ball.x - postX;
  const dy = ball.y - postY;
  const dist = Math.hypot(dx, dy);
  const minDist = ballR + postR;

  if (dist < minDist && dist > 0.0001) {
    const nx = dx / dist;
    const ny = dy / dist;
    const overlap = minDist - dist;

    ball.x += nx * overlap;
    ball.y += ny * overlap;

    const relVel = ball.vx * nx + ball.vy * ny;
    if (relVel < 0) {
      const restitution = 0.8;
      ball.vx -= (1 + restitution) * relVel * nx;
      ball.vy -= (1 + restitution) * relVel * ny;
      events.push({ type: 'head', x: ball.x, y: ball.y });
    }
  }
}

// 공과 캐릭터(머리 + 발) 충돌 및 킥/헤딩/스킬 효과 처리
function resolveBallPlayerCollisions(room, events) {
  const ball = room.ball;
  const ballR = ball.radius || BALL_CFG.R;

  for (const ent of room.entities) {
    const headR = getEntityHeadR(ent);
    const isGiant = (ent.giantTimer || 0) > 0;

    // 0. 공에 걸린 스킬 효과(파이어 샷 / 아이스 볼)가 상대팀 선수에게 적중했을 때
    const checkDist = Math.hypot(ball.x - ent.x, ball.y - ent.y);
    if (checkDist <= ballR + headR + 8 && ball.effect && ball.effectTeam !== ent.team) {
      if (ball.effect === 'ice') {
        ent.freezeTimer = PLAYER_CFG.FREEZE_DURATION;
        ent.kickTimer = 0;
        ent.dashTimer = 0;
        ball.effect = null;
        ball.effectTimer = 0;
        events.push({ type: 'skill', skill: 'freeze', slotIndex: ent.slotIndex, x: ent.x, y: ent.y });
      } else if (ball.effect === 'fire' && Math.hypot(ball.vx, ball.vy) > 650) {
        ent.stunTimer = Math.max(ent.stunTimer || 0, 0.85);
        ent.vy = -340;
        ent.onGround = false;
        ball.effect = null;
        ball.effectTimer = 0;
        events.push({ type: 'stomp', x: ent.x, y: ent.y });
      }
    }

    // 1. 머리(원)와 공(원) 충돌 (헤딩)
    const dx = ball.x - ent.x;
    const dy = ball.y - ent.y;
    const dist = Math.hypot(dx, dy);
    const minDist = ballR + headR;

    if (dist < minDist && dist > 0.0001) {
      const nx = dx / dist;
      const ny = dy / dist;
      const overlap = minDist - dist;

      ball.x += nx * overlap;
      ball.y += ny * overlap;
      ball.lastTouchTeam = ent.team;
      ball.lastTouchSlot = ent.slotIndex;

      // 파이어 샷 충전 상태에서 헤딩 시 초고속 파이어 헤딩 슛!
      if ((ent.fireChargeTimer || 0) > 0) {
        ent.fireChargeTimer = 0;
        ball.vx = ent.facing * 1480;
        ball.vy = -420;
        ball.effect = 'fire';
        ball.effectTeam = ent.team;
        ball.effectTimer = 2.6;
        events.push({ type: 'skill', skill: 'fire_hit', x: ball.x, y: ball.y });
      } else if ((ent.dashTimer || 0) > 0) {
        // 대시 중 공과 충돌 시 강하게 전방으로 쳐냄
        ball.vx = ent.facing * 1240;
        ball.vy = -420;
        events.push({ type: 'kick', x: ball.x, y: ball.y });
      } else {
        const rvx = ball.vx - ent.vx;
        const rvy = ball.vy - ent.vy;
        const normalVel = rvx * nx + rvy * ny;

        if (normalVel < 0) {
          const bounce = isGiant ? 0.92 : 0.78;
          ball.vx -= (1 + bounce) * normalVel * nx;
          ball.vy -= (1 + bounce) * normalVel * ny;
        }

        // 머리 중심 -> 공 방향으로 최소 반발 힘 보장 (거대화 중에는 묵직하게 튕겨냄)
        const headBoost = (ent.onGround ? 400 : 530) * (isGiant ? 1.35 : 1.0);
        const currentOutVel = ball.vx * nx + ball.vy * ny;
        if (currentOutVel < headBoost) {
          ball.vx += nx * (headBoost - currentOutVel) + ent.vx * 0.35;
          ball.vy += ny * (headBoost - currentOutVel) + ent.vy * 0.25;
        }

        events.push({ type: 'head', x: ball.x, y: ball.y });
      }
    }

    // 2. 발(원)과 공(원) 충돌 및 킥 판정
    const foot = getFootCenter(ent);
    const fdx = ball.x - foot.x;
    const fdy = ball.y - foot.y;
    const fDist = Math.hypot(fdx, fdy);
    const fMinDist = ballR + (foot.r || PLAYER_CFG.FOOT_R) + (foot.isKicking ? 16 : 0);

    if (fDist < fMinDist && fDist > 0.0001) {
      ball.lastTouchTeam = ent.team;
      ball.lastTouchSlot = ent.slotIndex;

      if (foot.isKicking) {
        // 파이어 샷 충전 상태에서 킥 적중 시 불꽃 강슛 발사!
        if ((ent.fireChargeTimer || 0) > 0) {
          ent.fireChargeTimer = 0;
          ball.vx = ent.facing * 1580;
          ball.vy = -460;
          ball.effect = 'fire';
          ball.effectTeam = ent.team;
          ball.effectTimer = 2.8;
          events.push({ type: 'skill', skill: 'fire_hit', x: ball.x, y: ball.y });
        } else {
          // 일반 킥 시 위쪽 대각선 방향으로 강한 힘 부여 (거대화 중에는 파워 1.25배)
          const powerMul = isGiant ? 1.25 : 1.0;
          const kickSpeedX = ent.facing * 1020 * powerMul + ent.vx * 0.35;
          const kickSpeedY = -680 * powerMul;
          ball.vx = kickSpeedX;
          ball.vy = kickSpeedY;
          events.push({ type: 'kick', x: ball.x, y: ball.y });
        }

        const fnx = fdx / fDist;
        const fny = fdy / fDist;
        ball.x = foot.x + fnx * fMinDist;
        ball.y = foot.y + fny * fMinDist;
      } else {
        // 평상시 발에 닿았을 때 드리블 반발
        const fnx = fdx / fDist;
        const fny = fdy / fDist;
        const overlap = fMinDist - fDist;
        ball.x += fnx * overlap;
        ball.y += fny * overlap;

        const rvx = ball.vx - ent.vx;
        const rvy = ball.vy - ent.vy;
        const nVel = rvx * fnx + rvy * fny;
        if (nVel < 0) {
          ball.vx -= 1.5 * nVel * fnx;
          ball.vy -= 1.5 * nVel * fny;
        }
      }
    }
  }
}

// ==================== 공중 랜덤 아이템 박스 스폰 및 획득 처리 ====================
function updateItemBoxes(room, events) {
  if (!room.settings.itemsEnabled) return;

  // 골대 방어막 타이머 감소
  if (room.goalShields.A > 0) room.goalShields.A = Math.max(0, room.goalShields.A - DT);
  if (room.goalShields.B > 0) room.goalShields.B = Math.max(0, room.goalShields.B - DT);

  // 최대 2개까지 경기장 중앙 공중에 아이템 박스 스폰
  if (room.itemBoxes.length < 2) {
    room.itemSpawnTimer -= DT;
    if (room.itemSpawnTimer <= 0) {
      room.itemSpawnTimer = 11.0 + Math.random() * 4.0;
      const boxX = FIELD.WIDTH * 0.28 + Math.random() * (FIELD.WIDTH * 0.44);
      const boxY = 480 + Math.random() * 230;
      room.itemBoxes.push({
        id: 'ib_' + Date.now() + '_' + Math.floor(Math.random() * 999),
        x: Math.round(boxX),
        y: Math.round(boxY),
        r: 30
      });
    }
  }

  const ball = room.ball;
  const ballR = ball.radius || BALL_CFG.R;

  for (let i = room.itemBoxes.length - 1; i >= 0; i--) {
    const box = room.itemBoxes[i];
    let pickerTeam = null;
    let pickerEnt = null;

    // 1) 플레이어 머리가 아이템 박스에 닿았는지 검사
    for (const ent of room.entities) {
      if (Math.hypot(ent.x - box.x, ent.y - box.y) <= PLAYER_CFG.HEAD_R + box.r) {
        pickerTeam = ent.team;
        pickerEnt = ent;
        break;
      }
    }

    // 2) 공이 날아가 아이템 박스를 맞췄는지 검사
    if (!pickerTeam && Math.hypot(ball.x - box.x, ball.y - box.y) <= ballR + box.r) {
      pickerTeam = ball.lastTouchTeam || (ball.vx >= 0 ? 'A' : 'B');
      pickerEnt = room.entities.find(e => e.slotIndex === ball.lastTouchSlot) ||
                  room.entities.find(e => e.team === pickerTeam);
    }

    if (pickerTeam) {
      room.itemBoxes.splice(i, 1);
      const chosen = ITEM_TYPES[Math.floor(Math.random() * ITEM_TYPES.length)];

      if (chosen.type === 'giant_ball') {
        ball.radius = 48; // 거대 축구공
        ball.sizeTimer = 8.0;
      } else if (chosen.type === 'mini_ball') {
        ball.radius = 17; // 초소형 탱탱볼
        ball.sizeTimer = 8.0;
      } else if (chosen.type === 'shield') {
        room.goalShields[pickerTeam] = 7.5; // 우리팀 골대 앞 에너지 방어막 7.5초
      } else if (chosen.type === 'speed_up') {
        // 획득한 선수(또는 해당 팀 전원) 스피드 부스트
        for (const ent of room.entities) {
          if (ent.team === pickerTeam) ent.speedBoostTimer = 7.0;
        }
      } else if (chosen.type === 'enemy_freeze') {
        // 상대 팀 전원 1.4초 빙결
        for (const ent of room.entities) {
          if (ent.team !== pickerTeam) {
            ent.freezeTimer = 1.4;
            ent.kickTimer = 0;
            ent.dashTimer = 0;
          }
        }
      }

      events.push({
        type: 'item',
        itemType: chosen.type,
        itemName: chosen.name,
        color: chosen.color,
        team: pickerTeam,
        pickerName: pickerEnt ? pickerEnt.nickname : (pickerTeam === 'A' ? room.settings.teamAName : room.settings.teamBName),
        x: box.x,
        y: box.y
      });
    }
  }
}

// 공 물리 이동 및 경기장/골대 충돌, 골 판정 (테마 & 날씨 & 골대 방어막 반영)
function updateBallPhysics(room, events) {
  const ball = room.ball;
  const prevY = ball.y;
  const themeCfg = THEMES[room.settings.theme] || THEMES.grass;
  const weather = room.settings.weather || 'clear';

  if (ball.effectTimer > 0) {
    ball.effectTimer = Math.max(0, ball.effectTimer - DT);
    if (ball.effectTimer <= 0) {
      ball.effect = null;
      ball.effectTeam = null;
    }
  }

  // 아이템으로 변한 공 크기 타이머 감소
  if (ball.sizeTimer > 0) {
    ball.sizeTimer = Math.max(0, ball.sizeTimer - DT);
    if (ball.sizeTimer <= 0) {
      ball.radius = BALL_CFG.R;
    }
  }

  const ballR = ball.radius || BALL_CFG.R;

  // 강풍(wind) 날씨일 때 주기적으로 바람 방향이 바뀌며 공을 밀어냄
  if (weather === 'wind') {
    room.windTimer -= DT;
    if (room.windTimer <= 0) {
      room.windTimer = 7.0 + Math.random() * 4.0;
      room.windDir = -room.windDir;
    }
    ball.vx += room.windDir * 240 * DT;
  }

  // 폭우(rain) 날씨일 때는 공이 물기를 머금어 약간 더 묵직하게 떨어지고 바운스가 살짝 낮아짐
  const weatherGravMul = weather === 'rain' ? 1.14 : 1.0;
  const restitution = (weather === 'rain' ? BALL_CFG.RESTITUTION * 0.92 : BALL_CFG.RESTITUTION) * (ballR < 22 ? 1.12 : 1.0);

  // 중력 및 공기저항
  ball.vy += BALL_CFG.GRAVITY * themeCfg.ballGravityMul * weatherGravMul * DT;
  ball.vx *= BALL_CFG.AIR_DRAG;
  ball.vy *= BALL_CFG.AIR_DRAG;

  // 최고 속도 제한
  const maxSpd = ballR < 22 ? BALL_CFG.MAX_SPEED * 1.15 : BALL_CFG.MAX_SPEED;
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed > maxSpd) {
    const scale = maxSpd / speed;
    ball.vx *= scale;
    ball.vy *= scale;
  }

  ball.x += ball.vx * DT;
  ball.y += ball.vy * DT;
  ball.angle += (ball.vx * DT) / ballR;

  // 바닥 충돌
  if (ball.y + ballR >= FIELD.GROUND_Y) {
    ball.y = FIELD.GROUND_Y - ballR;
    if (Math.abs(ball.vy) > 100) {
      events.push({ type: 'bounce', x: ball.x, y: ball.y });
    }
    ball.vy = -ball.vy * Math.min(0.92, restitution);
    ball.vx *= themeCfg.groundFriction;
    if (Math.abs(ball.vy) < 38) ball.vy = 0;
  }

  // 천장 충돌
  if (ball.y - ballR <= FIELD.CEILING_Y) {
    ball.y = FIELD.CEILING_Y + ballR;
    ball.vy = -ball.vy * Math.min(0.92, restitution);
  }

  // 골대 방어막(Shield) 아이템 충돌 처리: 골라인 진입 직전에 강하게 튕겨냄!
  if (room.goalShields.A > 0 && ball.y > FIELD.GOAL_TOP_Y - 10) {
    const shieldX = FIELD.GOAL_WIDTH + 6;
    if (ball.x - ballR <= shieldX && ball.vx < 0) {
      ball.x = shieldX + ballR;
      ball.vx = Math.max(550, Math.abs(ball.vx) * 1.05);
      events.push({ type: 'head', x: ball.x, y: ball.y });
    }
  }
  if (room.goalShields.B > 0 && ball.y > FIELD.GOAL_TOP_Y - 10) {
    const shieldX = FIELD.WIDTH - FIELD.GOAL_WIDTH - 6;
    if (ball.x + ballR >= shieldX && ball.vx > 0) {
      ball.x = shieldX - ballR;
      ball.vx = -Math.max(550, Math.abs(ball.vx) * 1.05);
      events.push({ type: 'head', x: ball.x, y: ball.y });
    }
  }

  // 좌/우 골대 상단 지붕 충돌 처리
  const inLeftGoalX = ball.x - ballR < FIELD.GOAL_WIDTH;
  const inRightGoalX = ball.x + ballR > FIELD.WIDTH - FIELD.GOAL_WIDTH;

  if (inLeftGoalX || inRightGoalX) {
    if (prevY + ballR <= FIELD.GOAL_TOP_Y && ball.y + ballR >= FIELD.GOAL_TOP_Y) {
      ball.y = FIELD.GOAL_TOP_Y - ballR;
      ball.vy = -Math.abs(ball.vy) * BALL_CFG.RESTITUTION;
      ball.vx *= 0.92;
    } else if (prevY - ballR >= FIELD.GOAL_TOP_Y && ball.y - ballR <= FIELD.GOAL_TOP_Y) {
      ball.y = FIELD.GOAL_TOP_Y + ballR;
      ball.vy = Math.abs(ball.vy) * 0.5;
    }
  }

  // 양쪽 크로스바(원형 모서리) 충돌
  collideBallWithPost(ball, FIELD.GOAL_WIDTH, FIELD.GOAL_TOP_Y, FIELD.CROSSBAR_R, events);
  collideBallWithPost(ball, FIELD.WIDTH - FIELD.GOAL_WIDTH, FIELD.GOAL_TOP_Y, FIELD.CROSSBAR_R, events);

  // 좌우 끝 벽 충돌
  if (ball.x - ballR <= 0) {
    ball.x = ballR;
    const factor = ball.y > FIELD.GOAL_TOP_Y ? 0.35 : BALL_CFG.RESTITUTION;
    ball.vx = Math.abs(ball.vx) * factor;
  }
  if (ball.x + ballR >= FIELD.WIDTH) {
    ball.x = FIELD.WIDTH - ballR;
    const factor = ball.y > FIELD.GOAL_TOP_Y ? 0.35 : BALL_CFG.RESTITUTION;
    ball.vx = -Math.abs(ball.vx) * factor;
  }

  // 공이 골대 위에 끼어 3초 이상 멈추면 자동으로 센터 리셋
  const onGoalRoof =
    (ball.x < FIELD.GOAL_WIDTH + 28 || ball.x > FIELD.WIDTH - FIELD.GOAL_WIDTH - 28) &&
    ball.y <= FIELD.GOAL_TOP_Y + 8;

  if (onGoalRoof && Math.hypot(ball.vx, ball.vy) < 48) {
    ball.stuckTimer += DT;
    if (ball.stuckTimer >= 3.0) {
      resetPositions(room, null);
      events.push({ type: 'whistle', message: '공이 골대 위에 멈춰 센터 리셋!' });
      return;
    }
  } else {
    ball.stuckTimer = 0;
  }

  // ==================== 골 판정 ====================
  const isBelowCrossbar = ball.y > FIELD.GOAL_TOP_Y + ballR * 0.32;

  if (isBelowCrossbar) {
    // 왼쪽 골대(A팀 진영)에 들어감 -> B팀 득점!
    if (ball.x < FIELD.GOAL_WIDTH - ballR * 0.22) {
      handleGoalScored(room, 'B', 'A', events);
    }
    // 오른쪽 골대(B팀 진영)에 들어감 -> A팀 득점!
    else if (ball.x > FIELD.WIDTH - FIELD.GOAL_WIDTH + ballR * 0.22) {
      handleGoalScored(room, 'A', 'B', events);
    }
  }
}

// 득점 처리 함수
function handleGoalScored(room, scoringTeam, concededTeam, events) {
  if (room.state !== 'playing') return;

  room.scores[scoringTeam] += 1;
  room.lastScorerTeam = scoringTeam;
  room.lastConcededTeam = concededTeam;

  events.push({
    type: 'goal',
    scoringTeam,
    concededTeam,
    scores: { ...room.scores }
  });

  if (room.isGoldenGoal) {
    room.state = 'gameover';
    room.winner = scoringTeam;
    events.push({ type: 'whistle', reason: 'gameover', winner: room.winner });
    return;
  }

  room.state = 'goal';
  room.goalResetTimer = 2.0;
}

// ==================== 메인 서버 루프 (60Hz) ====================
setInterval(() => {
  const now = Date.now();

  for (const [code, room] of rooms.entries()) {
    room.tickCount++;
    const events = [];

    // 1. 접속이 끊긴 플레이어 10초 경과 시 봇으로 대체
    let lobbyChanged = false;
    for (let i = 0; i < room.slots.length; i++) {
      const slot = room.slots[i];
      if (slot && !slot.isBot && slot.disconnectedAt) {
        if (now - slot.disconnectedAt >= 10000) {
          slot.isBot = true;
          slot.disconnectedAt = null;
          slot.nickname = `${slot.nickname}(AI)`;
          slot.ready = true;
          const ent = room.entities.find(e => e.slotIndex === i);
          if (ent) {
            ent.isBot = true;
            ent.nickname = slot.nickname;
          }
          lobbyChanged = true;
        }
      }
    }
    if (lobbyChanged) {
      broadcastLobby(room);
    }

    // 방에 실제 접속 중인 인간 플레이어가 한 명도 없으면 방 삭제
    const activeHumans = room.slots.filter(s => s && !s.isBot && !s.disconnectedAt);
    const waitingHumans = room.slots.filter(s => s && !s.isBot && s.disconnectedAt);
    if (activeHumans.length === 0 && waitingHumans.length === 0) {
      rooms.delete(code);
      continue;
    }

    // 2. 방 상태별 업데이트
    if (room.state === 'countdown') {
      const prevCeil = Math.ceil(room.countdownTimer);
      room.countdownTimer -= DT;
      const nextCeil = Math.ceil(room.countdownTimer);

      if (room.countdownTimer <= 0) {
        room.state = 'playing';
        events.push({ type: 'whistle', reason: 'kickoff' });
      } else if (nextCeil !== prevCeil && nextCeil > 0) {
        events.push({ type: 'countdown', count: nextCeil });
      }
    } else if (room.state === 'playing') {
      if (!room.isGoldenGoal) {
        room.timeRemaining = Math.max(0, room.timeRemaining - DT);
        if (room.timeRemaining <= 0) {
          if (room.scores.A !== room.scores.B) {
            room.state = 'gameover';
            room.winner = room.scores.A > room.scores.B ? 'A' : 'B';
            events.push({ type: 'whistle', reason: 'gameover', winner: room.winner });
          } else {
            room.isGoldenGoal = true;
            events.push({ type: 'whistle', reason: 'goldengoal' });
          }
        }
      }

      // 봇 AI 및 플레이어 물리 업데이트
      for (const ent of room.entities) {
        if (ent.isBot || room.slots[ent.slotIndex]?.disconnectedAt) {
          updateBotAI(room, ent);
        }
        updateEntityPhysics(room, ent, events);
        ent.lastProcessedSeq = ent.input.seq || 0;
      }

      resolvePlayerCollisions(room.entities, events);
      resolveBallPlayerCollisions(room, events);
      updateBallPhysics(room, events);
      updateItemBoxes(room, events);

    } else if (room.state === 'goal') {
      for (const ent of room.entities) {
        if (ent.emoteTimer > 0) {
          ent.emoteTimer = Math.max(0, ent.emoteTimer - DT);
          if (ent.emoteTimer <= 0) ent.emote = null;
        }
      }
      updateBallPhysics(room, []);
      room.goalResetTimer -= DT;

      if (room.goalResetTimer <= 0) {
        resetPositions(room, room.lastConcededTeam);
        room.state = 'playing';
        events.push({ type: 'whistle', reason: 'restart' });
      }
    }

    if (events.length > 0) {
      io.to(room.code).emit('gameEvents', events);
    }

    if (room.state !== 'lobby') {
      io.to(room.code).emit('gameState', {
        t: now,
        state: room.state,
        teamSize: room.settings.teamSize,
        theme: room.settings.theme,
        weather: room.settings.weather,
        windDir: room.windDir,
        goalShields: {
          A: Math.round(room.goalShields.A * 10) / 10,
          B: Math.round(room.goalShields.B * 10) / 10
        },
        itemBoxes: room.itemBoxes,
        countdown: Math.ceil(room.countdownTimer),
        timeRemaining: room.timeRemaining,
        isGoldenGoal: room.isGoldenGoal,
        scores: room.scores,
        winner: room.winner,
        lastScorerTeam: room.lastScorerTeam,
        entities: room.entities.map(e => ({
          slotIndex: e.slotIndex,
          team: e.team,
          nickname: e.nickname,
          isBot: e.isBot,
          skill: e.skill || 'dash',
          x: Math.round(e.x * 10) / 10,
          y: Math.round(e.y * 10) / 10,
          vx: Math.round(e.vx * 10) / 10,
          vy: Math.round(e.vy * 10) / 10,
          facing: e.facing,
          onGround: e.onGround,
          kickTimer: Math.round(e.kickTimer * 1000) / 1000,
          stunTimer: Math.round((e.stunTimer || 0) * 1000) / 1000,
          freezeTimer: Math.round((e.freezeTimer || 0) * 1000) / 1000,
          skillCooldown: Math.round((e.skillCooldown || 0) * 100) / 100,
          dashTimer: Math.round((e.dashTimer || 0) * 1000) / 1000,
          fireChargeTimer: Math.round((e.fireChargeTimer || 0) * 100) / 100,
          giantTimer: Math.round((e.giantTimer || 0) * 100) / 100,
          speedBoostTimer: Math.round((e.speedBoostTimer || 0) * 100) / 100,
          emote: e.emote || null,
          emoteTimer: Math.round((e.emoteTimer || 0) * 100) / 100,
          seq: e.lastProcessedSeq
        })),
        ball: {
          x: Math.round(room.ball.x * 10) / 10,
          y: Math.round(room.ball.y * 10) / 10,
          vx: Math.round(room.ball.vx * 10) / 10,
          vy: Math.round(room.ball.vy * 10) / 10,
          angle: Math.round(room.ball.angle * 100) / 100,
          radius: room.ball.radius || BALL_CFG.R,
          effect: room.ball.effect || null
        }
      });
    }
  }
}, 1000 / TICK_RATE);

// ==================== Socket.io 이벤트 핸들러 ====================
io.on('connection', (socket) => {
  let currentRoomCode = null;
  let currentPlayerToken = null;

  // 1. 방 만들기
  socket.on('createRoom', ({ nickname, playerToken, settings }, callback) => {
    const cleanName = (nickname || 'Player').trim().slice(0, 12) || 'Player';
    currentPlayerToken = playerToken || socket.id;

    const room = createRoom(socket.id, currentPlayerToken, cleanName, settings);
    currentRoomCode = room.code;
    socket.join(room.code);

    broadcastLobby(room);
    if (callback) callback({ ok: true, code: room.code, slotIndex: 0 });
  });

  // 2. 방 코드로 입장 (또는 10초 내 재접속)
  socket.on('joinRoom', ({ code, nickname, playerToken }, callback) => {
    const cleanCode = (code || '').trim().toUpperCase();
    const cleanName = (nickname || 'Player').trim().slice(0, 12) || 'Player';
    currentPlayerToken = playerToken || socket.id;

    const room = rooms.get(cleanCode);
    if (!room) {
      return callback && callback({ ok: false, message: '존재하지 않는 방 코드입니다.' });
    }

    // 10초 재접속 대기 중인 플레이어인지 확인
    const reconnectIdx = room.slots.findIndex(
      s => s && !s.isBot && s.playerToken === currentPlayerToken
    );

    if (reconnectIdx !== -1) {
      const slot = room.slots[reconnectIdx];
      slot.id = socket.id;
      slot.disconnectedAt = null;
      slot.nickname = cleanName;

      const ent = room.entities.find(e => e.slotIndex === reconnectIdx);
      if (ent) {
        ent.id = socket.id;
        ent.isBot = false;
        ent.nickname = cleanName;
      }

      currentRoomCode = room.code;
      socket.join(room.code);
      broadcastLobby(room);
      return callback && callback({
        ok: true,
        code: room.code,
        slotIndex: reconnectIdx,
        reconnected: true,
        state: room.state,
        settings: room.settings
      });
    }

    if (room.state !== 'lobby') {
      return callback && callback({ ok: false, message: '이미 경기가 진행 중인 방입니다.' });
    }

    // 빈 슬롯(또는 봇 슬롯) 찾기
    let targetSlot = room.slots.findIndex(s => s === null);
    if (targetSlot === -1) {
      targetSlot = room.slots.findIndex(s => s && s.isBot);
    }
    if (targetSlot === -1) {
      const maxPlayers = room.settings.teamSize * 2;
      return callback && callback({ ok: false, message: `방 인원(${maxPlayers}명)이 가득 찼습니다.` });
    }

    room.slots[targetSlot] = {
      id: socket.id,
      playerToken: currentPlayerToken,
      nickname: cleanName,
      isBot: false,
      ready: false,
      skill: 'dash',
      disconnectedAt: null
    };

    currentRoomCode = room.code;
    socket.join(room.code);
    broadcastLobby(room);

    if (callback) {
      callback({
        ok: true,
        code: room.code,
        slotIndex: targetSlot,
        state: room.state,
        settings: room.settings
      });
    }
  });

  // 3. 대기실에서 A팀/B팀 슬롯 선택 및 변경 (빈자리가 없어도 클릭한 사람/봇과 즉시 자리 교체)
  socket.on('selectSlot', ({ slotIndex }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'lobby') return;
    if (slotIndex < 0 || slotIndex >= room.slots.length) return;

    const currentIdx = room.slots.findIndex(s => s && s.playerToken === currentPlayerToken);
    if (currentIdx === -1 || currentIdx === slotIndex) return;

    const mySlot = room.slots[currentIdx];
    const target = room.slots[slotIndex];

    // 내 준비 해제 (다른 사람과 자리를 바꾼 경우 상대방 준비도 해제하여 실수로 바로 시작되는 것 방지)
    mySlot.ready = false;
    if (target && !target.isBot) {
      target.ready = false;
    }

    room.slots[slotIndex] = mySlot;
    room.slots[currentIdx] = target;
    broadcastLobby(room);
  });

  // 4. 빈 슬롯에 AI 봇 토글
  socket.on('toggleBotSlot', ({ slotIndex }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'lobby') return;
    if (slotIndex < 0 || slotIndex >= room.slots.length) return;

    const target = room.slots[slotIndex];
    if (!target) {
      room.slots[slotIndex] = {
        id: `bot_${slotIndex}`,
        playerToken: `bot_${slotIndex}`,
        nickname: BOT_NAMES[slotIndex % BOT_NAMES.length],
        isBot: true,
        ready: true,
        skill: SKILL_TYPES[slotIndex % SKILL_TYPES.length],
        disconnectedAt: null
      };
    } else if (target.isBot) {
      room.slots[slotIndex] = null;
    }
    broadcastLobby(room);
    checkStartConditions(room);
  });

  // 4-2. 대기실에서 내 스킬 선택 (dash / fire / freeze)
  socket.on('selectSkill', ({ skill }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'lobby') return;
    if (!SKILL_TYPES.includes(skill)) return;

    const slot = room.slots.find(s => s && s.playerToken === currentPlayerToken);
    if (!slot) return;

    slot.skill = skill;
    broadcastLobby(room);
  });

  // 5. 방 설정 변경 (모드 1v1/2v2/3v3, 경기 시간, 팀 이름, AI 봇 자동 채우기)
  socket.on('updateSettings', (newSettings) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'lobby') return;

    if (newSettings.teamSize && [1, 2, 3].includes(Number(newSettings.teamSize))) {
      resizeRoomSlots(room, Number(newSettings.teamSize));
    }
    if (newSettings.matchDuration) {
      room.settings.matchDuration = Math.max(30, Math.min(600, Number(newSettings.matchDuration)));
    }
    if (typeof newSettings.teamAName === 'string') {
      room.settings.teamAName = newSettings.teamAName.trim().slice(0, 12) || 'Korea';
    }
    if (typeof newSettings.teamBName === 'string') {
      room.settings.teamBName = newSettings.teamBName.trim().slice(0, 12) || 'Brazil';
    }
    if (newSettings.fillWithBots !== undefined) {
      room.settings.fillWithBots = !!newSettings.fillWithBots;
    }
    if (newSettings.theme && ['grass', 'ice', 'space'].includes(newSettings.theme)) {
      room.settings.theme = newSettings.theme;
    }
    if (newSettings.weather && ['clear', 'rain', 'snow', 'wind'].includes(newSettings.weather)) {
      room.settings.weather = newSettings.weather;
    }
    if (newSettings.itemsEnabled !== undefined) {
      room.settings.itemsEnabled = !!newSettings.itemsEnabled;
    }
    broadcastLobby(room);
    checkStartConditions(room);
  });

  // 6. 준비(Ready) 버튼 토글
  socket.on('toggleReady', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'lobby') return;

    const slot = room.slots.find(s => s && s.playerToken === currentPlayerToken);
    if (!slot) return;

    slot.ready = !slot.ready;
    broadcastLobby(room);
    checkStartConditions(room);
  });

  // 7. 경기 종료 후 대기실(로비)로 돌아가기
  socket.on('returnToLobby', () => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== 'gameover') return;

    room.state = 'lobby';
    for (let i = 0; i < room.slots.length; i++) {
      if (room.slots[i] && !room.slots[i].isBot) {
        room.slots[i].ready = false;
      }
    }
    broadcastLobby(room);
  });

  // 8. 클라이언트 입력 수신
  socket.on('playerInput', (inputData) => {
    const room = rooms.get(currentRoomCode);
    if (!room || (room.state !== 'playing' && room.state !== 'goal')) return;

    const ent = room.entities.find(e => e.playerToken === currentPlayerToken && !e.isBot);
    if (!ent) return;

    ent.input = {
      left: !!inputData.left,
      right: !!inputData.right,
      jump: !!inputData.jump,
      kick: !!inputData.kick,
      skill: !!inputData.skill,
      seq: Number(inputData.seq) || 0
    };

    const isDisabled = (ent.stunTimer || 0) > 0 || (ent.freezeTimer || 0) > 0;

    // 짧게 톡 누른 킥 입력도 놓치지 않도록 즉시 킥 스윙 모션 발동
    if (ent.input.kick && !isDisabled && ent.kickCooldown <= 0 && ent.kickTimer <= 0 && room.state === 'playing') {
      ent.kickTimer = PLAYER_CFG.KICK_DURATION;
      ent.kickCooldown = PLAYER_CFG.KICK_COOLDOWN;
      io.to(room.code).emit('gameEvents', [{ type: 'swing', slotIndex: ent.slotIndex, x: ent.x, y: ent.y }]);
    }

    // 짧게 누른 E키 스킬 입력도 놓치지 않도록 즉시 스킬 발동
    if (ent.input.skill && !isDisabled && (ent.skillCooldown || 0) <= 0 && room.state === 'playing') {
      const evs = [];
      if (triggerPlayerSkill(room, ent, evs) && evs.length > 0) {
        io.to(room.code).emit('gameEvents', evs);
      }
    }
  });

  // 8-2. 감정표현 (1, 2, 3, 4번 키 -> 😂, ✌️, 😢, 😝)
  socket.on('playerEmote', ({ index }) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state === 'lobby') return;

    const emoteIdx = Number(index);
    if (isNaN(emoteIdx) || emoteIdx < 0 || emoteIdx >= EMOTE_LIST.length) return;

    const ent = room.entities.find(e => e.playerToken === currentPlayerToken && !e.isBot);
    if (!ent) return;

    ent.emote = EMOTE_LIST[emoteIdx];
    ent.emoteTimer = EMOTE_DURATION;
    io.to(room.code).emit('gameEvents', [{
      type: 'emote',
      slotIndex: ent.slotIndex,
      emote: ent.emote
    }]);
  });

  // 9. 연결 종료 처리
  socket.on('disconnect', () => {
    if (!currentRoomCode) return;
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    const slotIdx = room.slots.findIndex(s => s && s.id === socket.id);
    if (slotIdx === -1) return;

    if (room.state === 'lobby') {
      room.slots[slotIdx] = null;
      const nextHuman = room.slots.find(s => s && !s.isBot);
      if (nextHuman) {
        room.hostToken = nextHuman.playerToken;
      }
      broadcastLobby(room);
    } else {
      room.slots[slotIdx].disconnectedAt = Date.now();
      broadcastLobby(room);
    }
  });
});

// 서버 실행
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`⚽ 온라인 헤드 사커 서버(1v1 / 2v2 / 3v3)가 시작되었습니다!`);
  console.log(`👉 로컬 접속 주소: http://localhost:${PORT}`);
  console.log(`====================================================`);
});
