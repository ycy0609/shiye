const express = require('express');
const session = require('express-session');
const pg = require('pg');
const multer = require('multer');
const bcrypt = require('bcrypt');
const path = require('path');
const fs = require('fs');
// ===== Render 兼容：支持 PostgreSQL =====
const USE_PG = !!process.env.DATABASE_URL;
let db, pgPool;
if (USE_PG) {
  const { Pool } = require('pg');
  pgPool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  console.log('[DB] PostgreSQL connected');
} else {
  const sqlite3 = require('sqlite3').verbose();
  db = new sqlite3.Database('./shiye.db');
  console.log('[DB] SQLite connected');
}

async function dbQuery(text, params, cb) {
  if (USE_PG) {
    try { const r = await pgPool.query(text, params); cb(null, r.rows); } catch(e) { cb(e); }
  } else {
    db.all(text, params || [], (err, rows) => cb(err, rows || []));
  }
}
async function dbGet(text, params, cb) {
  if (USE_PG) {
    try { const r = await pgPool.query(text, params); cb(null, r.rows[0]); } catch(e) { cb(e); }
  } else {
    db.get(text, params || [], cb);
  }
}
async function dbRun(text, params, cb) {
  if (USE_PG) {
    try { const r = await pgPool.query(text, params); cb(null, r); } catch(e) { cb(e); }
  } else {
    db.run(text, params || [], cb);
  }
}

// 建表
(async () => {
  if (USE_PG) {
    await pgPool.query(`CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, avatar TEXT DEFAULT '/uploads/default-avatar.svg', gender TEXT DEFAULT '', location TEXT DEFAULT '', created_at TIMESTAMP DEFAULT NOW())`).catch(()=>{});
    await pgPool.query(`CREATE TABLE IF NOT EXISTS posts (id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, content TEXT, media_url TEXT, media_type TEXT, created_at TIMESTAMP DEFAULT NOW())`).catch(()=>{});
  } else {
    db.serialize(() => {
      db.run(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, avatar TEXT DEFAULT '/uploads/default-avatar.svg', gender TEXT DEFAULT '', location TEXT DEFAULT '', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
      db.run(`CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, content TEXT, media_url TEXT, media_type TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id))`);
    });
  }
  console.log('[DB] Tables ensured');
})();


const app = express();

const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

// ============ 数据库初始化 ============
let db; // 在 dev 用 sqlite，prod 用 pg
let usePg = !!process.env.DATABASE_URL;

if (usePg) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  db = pool;
  console.log('Using PostgreSQL');
} else {
  const sqlite3 = require('sqlite3').verbose();
  db = new sqlite3.Database('./shiye.db');
  console.log('Using SQLite');
}

// 建表
async function initDB() {
  if (usePg) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        avatar TEXT DEFAULT '/uploads/default-avatar.svg',
        gender TEXT DEFAULT '',
        location TEXT DEFAULT '',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS posts (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT,
        media_url TEXT,
        media_type TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
  } else {
    db.serialize(() => {
      db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        avatar TEXT DEFAULT '/uploads/default-avatar.svg',
        gender TEXT DEFAULT '',
        location TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      db.run(`CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        content TEXT,
        media_url TEXT,
        media_type TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id)
      )`);
    });
  }
  console.log('DB initialized');
}

// ============ 工具函数（兼容 pg/sqlite）============
function dbGet(sql, params, cb) {
  if (usePg) {
    db.query(sql.replace(/\?/g, () => `$${params.length}`) || sql, params)
      .then(r => cb(null, r.rows[0]))
      .catch(e => cb(e));
  } else {
    db.get(sql, params, cb);
  }
}
function dbAll(sql, params, cb) {
  if (usePg) {
    // 简化版：只支持单 ? 占位符
    let idx = 0;
    const fixedSql = sql.replace(/\?/g, () => `$${++idx}`);
    db.query(fixedSql, params || [])
      .then(r => cb(null, r.rows))
      .catch(e => cb(e));
  } else {
    db.all(sql, params || [], cb);
  }
}
function dbRun(sql, params, cb) {
  if (usePg) {
    let idx = 0;
    const fixedSql = sql.replace(/\?/g, () => `$${++idx}`);
    db.query(fixedSql, params || [])
      .then(r => cb.call({ lastID: r.rows?.[0]?.id || 0 }, null))
      .catch(e => cb(e));
  } else {
    db.run(sql, params, cb);
  }
}

// ============ 默认头像 ============
const defaultAvatarPath = path.join(__dirname, 'public', 'uploads', 'default-avatar.svg');
if (!fs.existsSync(path.join(__dirname, 'public'))) {
  fs.mkdirSync(path.join(__dirname, 'public', 'uploads'), { recursive: true });
}
if (!fs.existsSync(defaultAvatarPath)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
    <circle cx="100" cy="100" r="100" fill="#667eea"/>
    <circle cx="100" cy="75" r="35" fill="#fff" opacity="0.9"/>
    <ellipse cx="100" cy="155" rx="55" ry="38" fill="#fff" opacity="0.9"/>
  </svg>`;
  fs.writeFileSync(defaultAvatarPath, svg);
}

// ============ 中间件 ============
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'public/uploads/'),
  filename: (req, file, cb) => {
    const name = Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname);
    cb(null, name);
  }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

app.set('view engine', 'ejs');
app.use(express.static('public'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'shiye-secret-key-2024',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 }
}));

app.locals.formatTime = function(dateStr) {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = (now - date) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + '分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + '小时前';
  if (diff < 604800) return Math.floor(diff / 86400) + '天前';
  return date.toLocaleDateString('zh-CN');
};

// ============ 认证 ============
function requireAuth(req, res, next) {
  if (req.session.userId) return next();
  res.redirect('/login');
}

// ============ 路由 ============

// 首页
app.get('/', (req, res) => {
  if (req.session.userId) return res.redirect('/timeline');
  res.redirect('/login');
});

// 注册
app.get('/register', (req, res) => res.render('register', { error: null }));

app.post('/register', async (req, res) => {
  const { username, password, confirmPassword } = req.body;
  if (!username || !password) return res.render('register', { error: '请输入用户名和密码' });
  if (password !== confirmPassword) return res.render('register', { error: '两次密码不一致' });
  if (password.length < 6) return res.render('register', { error: '密码至少6位' });

  const hash = await bcrypt.hash(password, 10);
  const sql = usePg
    ? `INSERT INTO users (username, password) VALUES ($1, $2) RETURNING id`
    : `INSERT INTO users (username, password) VALUES (?, ?)`;
  
  if (usePg) {
    try {
      const r = await db.query(sql, [username, hash]);
      req.session.userId = r.rows[0].id;
      req.session.username = username;
      res.redirect('/setup-profile');
    } catch(e) {
      res.render('register', { error: '用户名已存在' });
    }
  } else {
    db.run(sql, [username, hash], function(err) {
      if (err) return res.render('register', { error: '用户名已存在' });
      req.session.userId = this.lastID;
      req.session.username = username;
      res.redirect('/setup-profile');
    });
  }
});

// 登录
app.get('/login', (req, res) => res.render('login', { error: null }));

app.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const sql = usePg
    ? `SELECT * FROM users WHERE username = $1`
    : `SELECT * FROM users WHERE username = ?`;
  const params = usePg ? [username] : [username];
  
  if (usePg) {
    const r = await db.query(sql, params);
    const user = r.rows[0];
    if (!user) return res.render('login', { error: '用户不存在' });
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.render('login', { error: '密码错误' });
    req.session.userId = user.id;
    req.session.username = user.username;
    res.redirect('/timeline');
  } else {
    db.get(sql, params, async (err, user) => {
      if (!user) return res.render('login', { error: '用户不存在' });
      const match = await bcrypt.compare(password, user.password);
      if (!match) return res.render('login', { error: '密码错误' });
      req.session.userId = user.id;
      req.session.username = user.username;
      res.redirect('/timeline');
    });
  }
});

// 退出
app.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/login'); });

// 完善资料
app.get('/setup-profile', requireAuth, async (req, res) => {
  const sql = usePg ? `SELECT * FROM users WHERE id = $1` : `SELECT * FROM users WHERE id = ?`;
  const params = usePg ? [req.session.userId] : [req.session.userId];
  if (usePg) {
    const r = await db.query(sql, params);
    res.render('setup-profile', { user: r.rows[0], error: null });
  } else {
    db.get(sql, params, (err, user) => res.render('setup-profile', { user, error: null }));
  }
});

app.post('/setup-profile', requireAuth, upload.single('avatar'), async (req, res) => {
  const { gender, location } = req.body;
  const avatar = req.file ? '/uploads/' + req.file.filename : null;
  let sql, params;
  if (avatar) {
    sql = usePg
      ? `UPDATE users SET gender=$1, location=$2, avatar=$3 WHERE id=$4`
      : `UPDATE users SET gender=?, location=?, avatar=? WHERE id=?`;
    params = usePg ? [gender||'', location||'', avatar, req.session.userId] : [gender||'', location||'', avatar, req.session.userId];
  } else {
    sql = usePg
      ? `UPDATE users SET gender=$1, location=$2 WHERE id=$3`
      : `UPDATE users SET gender=?, location=? WHERE id=?`;
    params = usePg ? [gender||'', location||'', req.session.userId] : [gender||'', location||'', req.session.userId];
  }
  if (usePg) {
    await db.query(sql, params);
    res.redirect('/timeline');
  } else {
    db.run(sql, params, () => res.redirect('/timeline'));
  }
});

// 时间线
app.get('/timeline', requireAuth, async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = 20;
  const offset = (page - 1) * limit;

  // 当前用户
  const userSql = usePg ? `SELECT * FROM users WHERE id=$1` : `SELECT * FROM users WHERE id=?`;
  const userParams = usePg ? [req.session.userId] : [req.session.userId];
  
  if (usePg) {
    const userR = await db.query(userSql, userParams);
    const currentUser = userR.rows[0];
    const postsSql = `
      SELECT posts.*, users.username, users.avatar, users.gender, users.location
      FROM posts JOIN users ON posts.user_id = users.id
      ORDER BY posts.created_at DESC LIMIT $1 OFFSET $2
    `;
    const postsR = await db.query(postsSql, [limit, offset]);
    const posts = postsR.rows.map(p => ({
      ...p,
      media_urls: p.media_url ? p.media_url.split(',').map(u => u.trim()) : []
    }));
    res.render('timeline', { currentUser, posts, page, hasMore: posts.length === limit });
  } else {
    db.get(userSql, userParams, (err, currentUser) => {
      db.all(`
        SELECT posts.*, users.username, users.avatar, users.gender, users.location
        FROM posts JOIN users ON posts.user_id = users.id
        ORDER BY posts.created_at DESC LIMIT ? OFFSET ?
      `, [limit, offset], (err, posts) => {
        posts = posts || [];
        posts.forEach(p => {
          p.media_urls = p.media_url ? p.media_url.split(',').map(u => u.trim()) : [];
        });
        res.render('timeline', { currentUser, posts, page, hasMore: posts.length === limit });
      });
    });
  }
});

// 发布帖子
app.post('/post', requireAuth, upload.array('media', 9), async (req, res) => {
  const { content } = req.body;
  if (!content && (!req.files || req.files.length === 0)) return res.redirect('/timeline');

  const mediaUrls = req.files ? req.files.map(f => '/uploads/' + f.filename) : [];
  const mediaType = req.files && req.files[0]?.mimetype?.startsWith('video/') ? 'video' : 'image';

  const sql = usePg
    ? `INSERT INTO posts (user_id, content, media_url, media_type) VALUES ($1,$2,$3,$4)`
    : `INSERT INTO posts (user_id, content, media_url, media_type) VALUES (?,?,?,?)`;
  const params = usePg
    ? [req.session.userId, content||'', mediaUrls.join(','), mediaType]
    : [req.session.userId, content||'', mediaUrls.join(','), mediaType];

  if (usePg) {
    await db.query(sql, params);
  } else {
    db.run(sql, params);
  }
  res.redirect('/timeline');
});

// 个人主页
app.get('/profile/:username?', requireAuth, async (req, res) => {
  const username = req.params.username || req.session.username;
  const userSql = usePg ? `SELECT * FROM users WHERE username=$1` : `SELECT * FROM users WHERE username=?`;
  
  if (usePg) {
    const userR = await db.query(userSql, [username]);
    const profileUser = userR.rows[0];
    if (!profileUser) return res.redirect('/timeline');
    const postsSql = `
      SELECT posts.*, users.username, users.avatar
      FROM posts JOIN users ON posts.user_id=users.id
      WHERE users.username=$1 ORDER BY posts.created_at DESC
    `;
    const postsR = await db.query(postsSql, [username]);
    const posts = postsR.rows.map(p => ({
      ...p,
      media_urls: p.media_url ? p.media_url.split(',').map(u=>u.trim()) : []
    }));
    const meR = await db.query(`SELECT * FROM users WHERE id=$1`, [req.session.userId]);
    res.render('profile', { currentUser: meR.rows[0], profileUser, posts, isOwnProfile: profileUser.id == req.session.userId });
  } else {
    db.get(userSql, [username], (err, profileUser) => {
      if (!profileUser) return res.redirect('/timeline');
      db.all(`
        SELECT posts.*, users.username, users.avatar
        FROM posts JOIN users ON posts.user_id=users.id
        WHERE users.username=? ORDER BY posts.created_at DESC
      `, [username], (err, posts) => {
        posts = posts || [];
        posts.forEach(p => p.media_urls = p.media_url ? p.media_url.split(',').map(u=>u.trim()) : []);
        db.get(`SELECT * FROM users WHERE id=?`, [req.session.userId], (err, currentUser) => {
          res.render('profile', { currentUser, profileUser, posts, isOwnProfile: profileUser.id == req.session.userId });
        });
      });
    });
  }
});

// ============ 启动 ============
initDB().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`拾页 running on http://localhost:${PORT} [${usePg ? 'PostgreSQL' : 'SQLite'}]`);
  });
});
