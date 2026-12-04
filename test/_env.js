'use strict';
// Each test file runs in its own process: point the database at a throw-away folder
// before anything requires src/db.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hockeyweb-test-'));
process.on('exit', () => { try { fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ } });
