const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'db.json');

function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function readDb() {
  if (!fs.existsSync(DB_FILE)) {
    const db = {
      users: [{
        id: 1,
        businessName: 'Chitloom Admin',
        email: 'admin@chitloom.zm',
        passwordHash: hashPassword('admin123'),
        role: 'admin',
        createdAt: new Date().toISOString()
      }],
      transactions: [],
      sessions: {},
      shares: {}
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
    return db;
  }
  const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
  if (!db.shares) db.shares = {};
  if (!db.sessions) db.sessions = {};
  if (!db.users) db.users = [];
  if (!db.transactions) db.transactions = [];
  return db;
}

function writeDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getSessionUser(req, db) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.replace('Bearer ', '').trim();
  if (!token || !db.sessions[token]) return null;
  return db.users.find(u => u.id === db.sessions[token]) || null;
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function calculateScore(user, txs) {
  let score = 30;
  const income = txs.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount), 0);
  const expense = txs.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount), 0);
  const net = income - expense;

  score += Math.min(30, txs.length * 3);

  if (income >= 5000) score += 25;
  else if (income >= 2000) score += 18;
  else if (income >= 500) score += 10;
  else if (income > 0) score += 5;

  if (income > 0 && net > 0) score += 15;
  else if (income > 0 && net === 0) score += 8;
  else if (income > 0) score += 3;

  if (income > 0 && expense <= income * 0.8) score += 10;

  return Math.max(0, Math.min(100, Math.round(score)));
}

const MIME_TYPES = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];

  // AUTH
  if (urlPath === '/api/signup' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { businessName, email, password } = JSON.parse(body);
        if (!businessName || !email || !password) return sendJson(res, 400, { error: 'All fields required' });
        const db = readDb();
        if (db.users.find(u => u.email.toLowerCase() === email.toLowerCase())) {
          return sendJson(res, 400, { error: 'Email already registered' });
        }
        const newUser = {
          id: Date.now(),
          businessName: businessName.trim(),
          email: email.trim().toLowerCase(),
          passwordHash: hashPassword(password),
          role: 'business',
          createdAt: new Date().toISOString()
        };
        db.users.push(newUser);
        const token = generateToken();
        db.sessions[token] = newUser.id;
        writeDb(db);
        sendJson(res, 201, {
          token,
          user: { id: newUser.id, businessName: newUser.businessName, email: newUser.email, role: newUser.role }
        });
      } catch { sendJson(res, 400, { error: 'Invalid request' }); }
    });
    return;
  }

  if (urlPath === '/api/login' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { email, password } = JSON.parse(body);
        const db = readDb();
        const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());
        if (!user || user.passwordHash !== hashPassword(password)) {
          return sendJson(res, 401, { error: 'Invalid email or password' });
        }
        const token = generateToken();
        db.sessions[token] = user.id;
        writeDb(db);
        sendJson(res, 200, {
          token,
          user: { id: user.id, businessName: user.businessName, email: user.email, role: user.role }
        });
      } catch { sendJson(res, 400, { error: 'Invalid request' }); }
    });
    return;
  }

  if (urlPath === '/api/logout' && req.method === 'POST') {
    const token = (req.headers['authorization'] || '').replace('Bearer ', '').trim();
    const db = readDb();
    delete db.sessions[token];
    writeDb(db);
    sendJson(res, 200, { success: true });
    return;
  }

  if (urlPath === '/api/me' && req.method === 'GET') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });
    sendJson(res, 200, { id: user.id, businessName: user.businessName, email: user.email, role: user.role });
    return;
  }

  // TRANSACTIONS
  if (urlPath === '/api/transactions' && req.method === 'GET') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });
    sendJson(res, 200, db.transactions.filter(t => t.userId === user.id));
    return;
  }

  if (urlPath === '/api/transactions' && req.method === 'POST') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { title, amount, type } = JSON.parse(body);
        const newTx = {
          id: Date.now(),
          userId: user.id,
          title: title || 'Untitled',
          amount: Number(amount),
          type: type === 'expense' ? 'expense' : 'income',
          date: 'Just now'
        };
        const freshDb = readDb();
        freshDb.transactions.unshift(newTx);
        writeDb(freshDb);
        sendJson(res, 201, newTx);
      } catch { sendJson(res, 400, { error: 'Invalid data' }); }
    });
    return;
  }

  if (urlPath.startsWith('/api/transactions/') && req.method === 'DELETE') {
    const id = Number(urlPath.split('/').pop());
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });
    db.transactions = db.transactions.filter(t => !(t.id === id && t.userId === user.id));
    writeDb(db);
    sendJson(res, 200, { success: true });
    return;
  }

  // SHARE PROFILE
  if (urlPath === '/api/share' && req.method === 'POST') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });

    let existingToken = Object.keys(db.shares).find(t => db.shares[t] === user.id);
    if (!existingToken) {
      existingToken = generateToken().slice(0, 16);
      db.shares[existingToken] = user.id;
      writeDb(db);
    }
    sendJson(res, 200, { token: existingToken, url: `/share/${existingToken}` });
    return;
  }

  if (urlPath === '/api/share' && req.method === 'DELETE') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user) return sendJson(res, 401, { error: 'Not logged in' });
    Object.keys(db.shares).forEach(t => {
      if (db.shares[t] === user.id) delete db.shares[t];
    });
    writeDb(db);
    sendJson(res, 200, { success: true });
    return;
  }

  if (urlPath.startsWith('/api/share/') && req.method === 'GET') {
    const token = urlPath.split('/').pop();
    const db = readDb();
    const userId = db.shares[token];
    const noCache = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache'
    };

    if (!userId) {
      res.writeHead(404, noCache);
      return res.end(JSON.stringify({ error: 'Profile not found or link revoked' }));
    }

    const user = db.users.find(u => u.id === userId);
    if (!user) {
      res.writeHead(404, noCache);
      return res.end(JSON.stringify({ error: 'Business not found' }));
    }

    const txs = db.transactions.filter(t => t.userId === user.id);
    const income = txs.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount), 0);
    const expense = txs.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount), 0);
    const score = calculateScore(user, txs);

    res.writeHead(200, noCache);
    res.end(JSON.stringify({
      businessName: user.businessName,
      joined: user.createdAt,
      txCount: txs.length,
      income, expense,
      net: income - expense,
      score,
      recent: txs.slice(0, 5)
    }));
    return;
  }

  // ADMIN
  if (urlPath === '/api/admin/users' && req.method === 'GET') {
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user || user.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
    const businesses = db.users.filter(u => u.role !== 'admin').map(u => {
      const txs = db.transactions.filter(t => t.userId === u.id);
      const income = txs.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount), 0);
      const expense = txs.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount), 0);
      return {
        id: u.id, businessName: u.businessName, email: u.email,
        createdAt: u.createdAt, txCount: txs.length,
        income, expense, net: income - expense,
        score: calculateScore(u, txs)
      };
    });
    sendJson(res, 200, {
      totalBusinesses: businesses.length,
      totalTransactions: db.transactions.length,
      businesses
    });
    return;
  }

  if (urlPath.startsWith('/api/admin/users/') && req.method === 'DELETE') {
    const id = Number(urlPath.split('/').pop());
    const db = readDb();
    const user = getSessionUser(req, db);
    if (!user || user.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
    db.users = db.users.filter(u => u.id !== id);
    db.transactions = db.transactions.filter(t => t.userId !== id);
    Object.keys(db.shares).forEach(t => {
      if (db.shares[t] === id) delete db.shares[t];
    });
    writeDb(db);
    sendJson(res, 200, { success: true });
    return;
  }

  // PAGES
  if (urlPath === '/admin') {
    const adminFile = path.join(__dirname, 'admin.html');
    if (fs.existsSync(adminFile)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return fs.createReadStream(adminFile).pipe(res);
    }
  }

  if (urlPath.startsWith('/share/')) {
    const shareFile = path.join(__dirname, 'share.html');
    if (fs.existsSync(shareFile)) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      return fs.createReadStream(shareFile).pipe(res);
    }
  }

  let filePath = urlPath === '/' ? '/index.html' : urlPath;
  filePath = path.join(__dirname, filePath);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(PORT, () => {
  console.log(`Chitloom running at http://localhost:${PORT}`);
  console.log(`Admin panel at http://localhost:${PORT}/admin`);
});