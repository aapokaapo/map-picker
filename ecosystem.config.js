// pm2 config: pm2 start ecosystem.config.js
// Must stay a single process (fork mode, 1 instance): rooms live in this process's memory.
module.exports = {
  apps: [{
    name: 'map-picker',
    script: 'server.js',
    cwd: __dirname,
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    max_memory_restart: '300M',
    kill_timeout: 5000, // give the server time to save rooms on stop/restart
    env: {
      NODE_ENV: 'production',
      PORT: 3000,
      ROOM_TTL_HOURS: 24,
      // DATA_FILE: '/var/lib/map-picker/rooms.json', // default: ./data/rooms.json
    },
  }],
};
