// Express + Socket.io Server for Apex Velocity 3D
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_RACERS = 8;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Serve static game assets cleanly
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});
app.get('/style.css', (_req, res) => {
  res.sendFile(path.join(__dirname, 'style.css'));
});
app.use('/src', express.static(path.join(__dirname, 'src')));
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));

const rooms = new Map();

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function serializeRoom(room) {
  return {
    code: room.code,
    isPrivate: room.isPrivate,
    hostId: room.hostId,
    levelId: room.levelId,
    status: room.status,
    maxRacers: MAX_RACERS,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      carId: p.carId,
      finished: p.finished,
      finishTimeMs: p.finishTimeMs
    }))
  };
}

function leaveCurrentRoom(socket) {
  for (const [code, room] of rooms.entries()) {
    const idx = room.players.findIndex((p) => p.id === socket.id);
    if (idx !== -1) {
      room.players.splice(idx, 1);
      socket.leave(code);
      if (room.players.length === 0) {
        rooms.delete(code);
      } else {
        if (room.hostId === socket.id) {
          room.hostId = room.players[0].id;
        }
        io.to(code).emit('room_update', serializeRoom(room));
      }
    }
  }
}

io.on('connection', (socket) => {
  socket.data.name = `Racer-${socket.id.slice(0, 4)}`;
  socket.data.carId = 1;

  socket.on('register_player', ({ name, carId }) => {
    if (name) socket.data.name = String(name).slice(0, 18);
    if (carId) socket.data.carId = Math.max(1, Math.min(100, Number(carId) || 1));
  });

  socket.on('quick_match', ({ name, carId } = {}) => {
    leaveCurrentRoom(socket);
    if (name) socket.data.name = String(name).slice(0, 18);
    if (carId) socket.data.carId = Math.max(1, Math.min(100, Number(carId) || 1));

    let targetRoom = null;
    for (const room of rooms.values()) {
      if (!room.isPrivate && room.status === 'waiting' && room.players.length < MAX_RACERS) {
        targetRoom = room;
        break;
      }
    }

    if (!targetRoom) {
      const code = generateRoomCode();
      targetRoom = {
        code,
        isPrivate: false,
        hostId: socket.id,
        levelId: 1,
        status: 'waiting',
        players: []
      };
      rooms.set(code, targetRoom);
    }

    targetRoom.players.push({
      id: socket.id,
      name: socket.data.name,
      carId: socket.data.carId,
      finished: false,
      finishTimeMs: 0
    });
    socket.join(targetRoom.code);
    socket.emit('room_joined', serializeRoom(targetRoom));
    io.to(targetRoom.code).emit('room_update', serializeRoom(targetRoom));
  });

  socket.on('create_private', ({ name, carId } = {}) => {
    leaveCurrentRoom(socket);
    if (name) socket.data.name = String(name).slice(0, 18);
    if (carId) socket.data.carId = Math.max(1, Math.min(100, Number(carId) || 1));

    const code = generateRoomCode();
    const room = {
      code,
      isPrivate: true,
      hostId: socket.id,
      levelId: 1,
      status: 'waiting',
      players: [
        {
          id: socket.id,
          name: socket.data.name,
          carId: socket.data.carId,
          finished: false,
          finishTimeMs: 0
        }
      ]
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_joined', serializeRoom(room));
  });

  socket.on('join_private', ({ code, name, carId } = {}) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) {
      socket.emit('room_error', { message: `Room "${cleanCode}" not found.` });
      return;
    }
    if (room.players.length >= MAX_RACERS) {
      socket.emit('room_error', { message: 'Room is full (8/8 racers).' });
      return;
    }
    if (room.status !== 'waiting') {
      socket.emit('room_error', { message: 'Race already in progress.' });
      return;
    }

    leaveCurrentRoom(socket);
    if (name) socket.data.name = String(name).slice(0, 18);
    if (carId) socket.data.carId = Math.max(1, Math.min(100, Number(carId) || 1));

    room.players.push({
      id: socket.id,
      name: socket.data.name,
      carId: socket.data.carId,
      finished: false,
      finishTimeMs: 0
    });
    socket.join(cleanCode);
    socket.emit('room_joined', serializeRoom(room));
    io.to(cleanCode).emit('room_update', serializeRoom(room));
  });

  socket.on('select_level', ({ code, levelId }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.levelId = Math.max(1, Math.min(100, Number(levelId) || 1));
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('update_car', ({ code, carId, name }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((pl) => pl.id === socket.id);
    if (!p) return;
    if (carId) p.carId = Math.max(1, Math.min(100, Number(carId) || 1));
    if (name) p.name = String(name).slice(0, 18);
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('start_race', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.status = 'racing';

    const racers = [];
    room.players.forEach((p, idx) => {
      p.finished = false;
      p.finishTimeMs = 0;
      racers.push({
        id: p.id,
        name: p.name,
        carId: p.carId,
        isBot: false,
        slotIndex: idx
      });
    });

    // Fill remaining slots up to 8 with AI bots
    const botNames = ['Bot-Vega', 'Bot-Kira', 'Bot-Axel', 'Bot-Sora', 'Bot-Dante', 'Bot-Nyx', 'Bot-Orion'];
    let botIdx = 0;
    while (racers.length < MAX_RACERS) {
      racers.push({
        id: `bot-${racers.length}`,
        name: botNames[botIdx % botNames.length],
        carId: Math.min(100, Math.max(1, Math.floor((room.levelId * 0.9) + botIdx * 3))),
        isBot: true,
        slotIndex: racers.length
      });
      botIdx++;
    }

    io.to(code).emit('race_start', {
      code: room.code,
      levelId: room.levelId,
      racers
    });
  });

  socket.on('player_state', (state) => {
    if (!state || !state.code) return;
    socket.to(state.code).emit('player_state', {
      ...state,
      id: socket.id
    });
  });

  socket.on('player_finished', ({ code, finishTimeMs }) => {
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.find((pl) => pl.id === socket.id);
    if (p) {
      p.finished = true;
      p.finishTimeMs = Number(finishTimeMs) || 0;
    }
    const allHumanFinished = room.players.every((pl) => pl.finished);
    if (allHumanFinished) {
      room.status = 'waiting';
      io.to(code).emit('room_update', serializeRoom(room));
    }
    io.to(code).emit('race_results', room.players.map((pl) => ({
      id: pl.id,
      name: pl.name,
      finished: pl.finished,
      finishTimeMs: pl.finishTimeMs
    })));
  });

  socket.on('leave_room', () => {
    leaveCurrentRoom(socket);
  });

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket);
  });
});

server.listen(PORT, () => {
  console.log(`Apex Velocity 3D server running at http://localhost:${PORT}`);
});
