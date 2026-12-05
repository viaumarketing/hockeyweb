'use strict';
// Each test file runs in its own process: point the database at a throw-away folder
// before anything requires src/db.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hockeyweb-test-'));
// recaps are written a few seconds after a game goes final; a test that wants them asks (recap.settled())
process.env.RECAP_DELAY_MS = '600000';
process.on('exit', () => { try { fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); } catch { /* ignore */ } });
