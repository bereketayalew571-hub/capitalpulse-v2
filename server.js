const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const publicDir = path.join(__dirname, "public");
const uploadsDir = path.join(__dirname, "uploads");
const dataDir = path.join(__dirname, "data");
const dbFile = path.join(dataDir, "db.json");

fs.mkdirSync(publicDir, { recursive: true });
fs.mkdirSync(uploadsDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

function readDb() {
  if (!fs.existsSync(dbFile)) {
    const initial = {
      users: {},
      investments: [],
      withdrawals: []
    };
    fs.writeFileSync(dbFile, JSON.stringify(initial, null, 2));
    return initial;
  }
  try {
    return JSON.parse(fs.readFileSync(dbFile, "utf8"));
  } catch (_) {
    return { users: {}, investments: [], withdrawals: [] };
  }
}

function writeDb(db) {
  fs.writeFileSync(dbFile, JSON.stringify(db, null, 2));
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${Date.now()}-${safeName}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }
});

app.use(express.json());
app.use(express.static(publicDir));
app.use("/uploads", express.static(uploadsDir));

// Register or sign in user + handle +1 invite increment via referral code
app.post("/api/users/auth", (req, res) => {
  const { mode, accountName, uniqueCode, referredBy } = req.body || {};
  if (!accountName || !uniqueCode) {
    return res.status(400).json({ error: "accountName and uniqueCode are required" });
  }

  const db = readDb();
  const cleanCode = String(uniqueCode).trim().toUpperCase();
  const cleanRef = referredBy ? String(referredBy).trim().toUpperCase() : "";

  let user = db.users[cleanCode];
  if (!user) {
    user = {
      accountName: String(accountName).trim(),
      uniqueCode: cleanCode,
      referredBy: mode === "create" ? cleanRef : "",
      inviteCount: 0,
      approvedAmount: 0,
      latestInvestStatus: "No investment submitted yet",
      createdAt: new Date().toISOString()
    };

    if (mode === "create" && cleanRef && cleanRef !== cleanCode) {
      if (!db.users[cleanRef]) {
        db.users[cleanRef] = {
          accountName: cleanRef,
          uniqueCode: cleanRef,
          referredBy: "",
          inviteCount: 0,
          approvedAmount: 0,
          latestInvestStatus: "No investment submitted yet",
          createdAt: new Date().toISOString()
        };
      }
      db.users[cleanRef].inviteCount = Number(db.users[cleanRef].inviteCount || 0) + 1;
    }
  } else {
    user.accountName = String(accountName).trim();
  }

  db.users[cleanCode] = user;
  writeDb(db);

  res.json({ ok: true, user });
});

// Submit investment + payment receipt file
app.post("/api/investments", upload.single("receipt"), (req, res) => {
  const { accountName, uniqueCode, channel, amount, tierMin, tierMax, requiredInvites } = req.body || {};
  if (!accountName || !amount) {
    return res.status(400).json({ error: "accountName and amount are required" });
  }

  const db = readDb();
  const code = (uniqueCode || "CP-INV101").toString().trim().toUpperCase();

  if (!db.users[code]) {
    db.users[code] = {
      accountName: String(accountName).trim(),
      uniqueCode: code,
      referredBy: "",
      inviteCount: 0,
      approvedAmount: 0,
      latestInvestStatus: "Pending Admin Approval"
    };
  } else {
    db.users[code].latestInvestStatus = "Pending Admin Approval";
  }

  const record = {
    id: "INV-" + Date.now(),
    accountName: String(accountName).trim(),
    uniqueCode: code,
    channel: channel || "CBE",
    amount: Number(amount),
    tierMin: Number(tierMin || 200),
    tierMax: Number(tierMax || 500),
    requiredInvites: Number(requiredInvites || 5),
    receiptFile: req.file ? req.file.filename : null,
    receiptUrl: req.file ? `/uploads/${req.file.filename}` : null,
    status: "Pending",
    createdAt: new Date().toISOString()
  };

  db.investments.push(record);
  writeDb(db);

  res.status(201).json({ ok: true, investment: record });
});

// Submit withdrawal request
app.post("/api/withdrawals", (req, res) => {
  const { id, accountCode, method, amount, accountNumber, accountName } = req.body || {};
  if (!amount || !accountNumber || !accountName) {
    return res.status(400).json({ error: "amount, accountNumber, and accountName are required" });
  }

  const db = readDb();
  const record = {
    id: id || "WD-" + Date.now(),
    accountCode: (accountCode || "CP-INV101").toString().trim().toUpperCase(),
    method: method || "Telebirr",
    amount: Number(amount),
    accountNumber: String(accountNumber).trim(),
    accountName: String(accountName).trim(),
    status: "Pending",
    acceptedByUser: false,
    createdAt: new Date().toISOString()
  };

  db.withdrawals.push(record);
  writeDb(db);

  res.status(201).json({ ok: true, withdrawal: record });
});

// Admin endpoint: get all investments and withdrawals
app.get("/api/admin/overview", (_req, res) => {
  const db = readDb();
  res.json({
    users: Object.values(db.users),
    investments: db.investments,
    withdrawals: db.withdrawals
  });
});

// Admin endpoint: approve or reject investment
app.post("/api/admin/investments/:id/decision", (req, res) => {
  const { decision } = req.body || {};
  if (!["Approved", "Rejected"].includes(decision)) {
    return res.status(400).json({ error: "decision must be Approved or Rejected" });
  }

  const db = readDb();
  const item = db.investments.find((inv) => inv.id === req.params.id);
  if (!item) {
    return res.status(404).json({ error: "Investment not found" });
  }

  const previousStatus = item.status;
  item.status = decision;

  if (decision === "Approved" && previousStatus !== "Approved" && db.users[item.uniqueCode]) {
    db.users[item.uniqueCode].approvedAmount =
      Number(db.users[item.uniqueCode].approvedAmount || 0) + Number(item.amount || 0);
    db.users[item.uniqueCode].latestInvestStatus = "Approved";
  } else if (decision === "Rejected" && db.users[item.uniqueCode]) {
    db.users[item.uniqueCode].latestInvestStatus = "Rejected";
  }

  writeDb(db);
  res.json({ ok: true, investment: item });
});

// Admin endpoint: approve or reject withdrawal
app.post("/api/admin/withdrawals/:id/decision", (req, res) => {
  const { decision } = req.body || {};
  if (!["Approved", "Rejected"].includes(decision)) {
    return res.status(400).json({ error: "decision must be Approved or Rejected" });
  }

  const db = readDb();
  const wd = db.withdrawals.find((w) => w.id === req.params.id);
  if (!wd) {
    return res.status(404).json({ error: "Withdrawal not found" });
  }

  wd.status = decision;
  writeDb(db);
  res.json({ ok: true, withdrawal: wd });
});

app.listen(PORT, () => {
  console.log(`CapitalPulse server running at http://localhost:${PORT}`);
});