// ═══════════════════════════════════════════════════════════════════
//  BBL 2026-27 FRIENDS AUCTION — SERVER
//  Settings: config.js   •   Players: Google Sheet (config.js → PLAYERS)
// ═══════════════════════════════════════════════════════════════════
const express = require("express")
const session = require("express-session")
const http = require("http")
const https = require("https")
const fs = require("fs")
const path = require("path")
const { Server } = require("socket.io")

const CONFIG = require("./config")
const { SET_NAMES, ROLE_OF_SET, setForRole } = require("./data/players")

const teams = CONFIG.teams
const clubs = CONFIG.clubs
const PORT = process.env.PORT || 3000
const DATA_FILE = path.join(__dirname, "auction_data_bbl.json")
const POOL_CACHE_FILE = path.join(__dirname, "players_cache.json")
const STATE_ID = "bbl-2026-27"

const POOL = []   // filled from the Google Sheet at startup

// Safe-to-share info for browsers (never send passwords)
const publicTeams = {}
Object.keys(teams).forEach(function (id) {
  publicTeams[id] = { name: teams[id].name, short: teams[id].short, color: teams[id].color }
})
const publicConfig = {
  title: CONFIG.TITLE,
  subtitle: CONFIG.SUBTITLE,
  purse: CONFIG.TEAM_PURSE,
  minPlayers: CONFIG.MIN_PLAYERS,
  maxPlayers: CONFIG.MAX_PLAYERS,
  maxOverseas: CONFIG.MAX_OVERSEAS,
  bidSteps: CONFIG.BID_STEPS,
  timer: CONFIG.TIMER_SECONDS
}

// ─── APP SETUP ───────────────────────────────────────────────────────
const app = express()
const server = http.createServer(app)
const io = new Server(server)

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || "bbl-2026-friends-auction",
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 30, httpOnly: true, sameSite: "lax" }
})

app.set("view engine", "ejs")
app.set("views", path.join(__dirname, "views"))
app.set("trust proxy", 1)
app.use(express.urlencoded({ extended: true }))
app.use(express.json())
app.use(express.static(path.join(__dirname, "public")))
app.use(sessionMiddleware)
io.engine.use(sessionMiddleware) // lets sockets know which team is logged in

app.use(function (req, res, next) {
  res.locals.config = publicConfig
  res.locals.clubs = clubs
  res.locals.publicTeams = publicTeams
  res.locals.fmt = fmt
  res.locals.captainOpen = captain.open
  res.locals.captains = currentCaptainInfo()
  next()
})

// ─── HELPERS ─────────────────────────────────────────────────────────
function fmt(n) {
  n = Number(n) || 0
  if (Math.abs(n) >= 10000000) return "₹" + parseFloat((n / 10000000).toFixed(2)) + " Cr"
  if (Math.abs(n) >= 100000) return "₹" + parseFloat((n / 100000).toFixed(1)) + " L"
  return "₹" + n.toLocaleString("en-IN")
}
function shuffle(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
function key(name) { return String(name || "").toLowerCase().trim() }
// club is optional: pass it when two players share a name (the two Tom Rogers)
function findPoolPlayer(name, club) {
  const k = key(name)
  return POOL.find(function (p) { return key(p.name) === k && (!club || p.club === club) }) || null
}
function findOwner(name, club) {
  const k = key(name)
  return Object.keys(teamState).find(function (id) {
    return teamState[id].players.some(function (p) { return key(p.name) === k && (!club || !p.club || p.club === club) })
  }) || null
}
function recount(ts) { ts.overseas = ts.players.filter(function (p) { return p.nationality === "Overseas" }).length }
function squadEntry(p, amount) {
  return { name: p.name, role: p.role, country: p.country, nationality: p.nationality, club: p.club, soldFor: amount }
}

// ─── STATE ───────────────────────────────────────────────────────────
let teamState = {}
let sets = {}
let soldHistory = []
let tradeNominations = {}
let unsoldNames = []
let replacements = []   // log of swaps: { at, teamId, team, out, outClub, in, inClub }
let currentSet = null
let currentPlayerIndex = -1
let auction = blankAuction()
let timer = 0
let interval = null
let appsScriptUrl = CONFIG.APPS_SCRIPT_URL

// Weekly captain rule. The admin opens a window whenever he wants, every team picks one
// player from its own squad, and when he closes it the picks are locked in. A team that
// did not pick keeps its previous captain. `weeks` is the permanent history.
//   picks: { teamId: { player, club, at } }            (only while the window is open)
//   weeks: [{ week, openedAt, lockedAt, captains: { teamId: { player, club, carried } } }]
let captain = blankCaptain()
function blankCaptain() { return { open: false, week: 0, openedAt: null, picks: {}, weeks: [] } }

function blankAuction() {
  return { status: "waiting", player: null, bid: 0, bidTeam: null, bidTeamName: null, result: null, setName: null, timerMax: CONFIG.TIMER_SECONDS }
}

function initTeamState() {
  teamState = {}
  Object.keys(teams).forEach(function (id) {
    teamState[id] = { name: teams[id].name, short: teams[id].short, color: teams[id].color, purse: CONFIG.TEAM_PURSE, players: [], overseas: 0 }
  })
}

function buildSets() {
  sets = {}
  SET_NAMES.forEach(function (name) {
    sets[name] = shuffle(POOL.filter(function (p) { return p.set === name }).map(function (p) {
      return Object.assign({}, p, { sold: false, unsold: false, soldTo: null, soldFor: null })
    }))
  })
}

function syncSetStatus() {
  const owners = {}
  Object.keys(teamState).forEach(function (id) {
    teamState[id].players.forEach(function (p) { owners[key(p.name)] = { teamId: id, soldFor: p.soldFor } })
  })
  const uns = new Set(unsoldNames.map(key))
  Object.values(sets).forEach(function (list) {
    list.forEach(function (p) {
      const o = owners[key(p.name)]
      p.sold = !!o
      p.soldTo = o ? o.teamId : null
      p.soldFor = o ? o.soldFor : null
      p.unsold = !o && uns.has(key(p.name))
    })
  })
}
function setUnsold(name, flag) {
  unsoldNames = unsoldNames.filter(function (n) { return key(n) !== key(name) })
  if (flag) unsoldNames.push(name)
}

// ─── NETWORK + CSV HELPERS ───────────────────────────────────────────
function fetchText(url) {
  return new Promise(function (resolve) {
    function get(u, hops) {
      if (hops > 8) return resolve("")
      try {
        const lib = u.indexOf("https") === 0 ? https : http
        lib.get(u, { headers: { "User-Agent": "Mozilla/5.0 (BBL-Auction)" } }, function (res) {
          if ([301, 302, 303, 307, 308].indexOf(res.statusCode) !== -1 && res.headers.location) {
            res.resume()
            return get(new URL(res.headers.location, u).toString(), hops + 1)
          }
          let body = ""
          res.setEncoding("utf8")
          res.on("data", function (c) { body += c })
          res.on("end", function () { resolve(res.statusCode === 200 ? body : "") })
        }).on("error", function () { resolve("") })
      } catch (e) { resolve("") }
    }
    get(url, 0)
  })
}
function fetchCSV(sheetId, gid) {
  return fetchText("https://docs.google.com/spreadsheets/d/" + sheetId + "/export?format=csv&gid=" + gid)
}
function parseCSVRow(row) {
  const out = []
  let cur = "", q = false
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]
    if (ch === '"') { if (q && row[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (ch === "," && !q) { out.push(cur.trim()); cur = "" }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}
function parseCSV(text) {
  const rows = []
  let row = [], cur = "", q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++ } else q = false } else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ",") { row.push(cur); cur = "" }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++
      row.push(cur); rows.push(row); row = []; cur = ""
    } else cur += ch
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row) }
  return rows
}

// ─── PLAYER POOL (Google Sheet → auction) ────────────────────────────
function headerKey(h) { return String(h || "").toLowerCase().replace(/[^a-z]/g, "") }

function clubCode(raw) {
  const s = String(raw || "").trim().toLowerCase()
  if (!s) return ""
  return Object.keys(clubs).find(function (code) {
    const full = clubs[code].name.toLowerCase()
    return s === code.toLowerCase() || s === full || s === full.split(" ").pop()
  }) || ""
}
// "50" → 50 lakh, "1.5 cr" → 1.5 crore, empty → null (default base price)
function parseBase(raw) {
  const s = String(raw == null ? "" : raw).trim().toLowerCase()
  if (!s) return null
  const n = parseFloat(s.replace(/[^\d.]/g, ""))
  if (isNaN(n) || n <= 0) return null
  return Math.round(n * (s.indexOf("cr") !== -1 ? 10000000 : 100000))
}

function normalizePlayers(list) {
  const out = [], seen = new Set(), warnings = []
  list.forEach(function (r) {
    const name = String(r.name || "").trim()
    if (!name) return
    const club = clubCode(r.team)
    // Same name in two different clubs is two players (e.g. the two Tom Rogers)
    const seenKey = key(name) + "|" + club
    if (seen.has(seenKey)) { warnings.push("Duplicate skipped: " + name + " (" + (r.team || "?") + ")"); return }
    seen.add(seenKey)
    let set = setForRole(r.role)
    if (!set) { warnings.push('Role "' + (r.role || "") + '" for ' + name + " → put in " + CONFIG.UNKNOWN_ROLE_SET); set = CONFIG.UNKNOWN_ROLE_SET }
    if (!club) warnings.push('Unknown team "' + (r.team || "") + '" for ' + name)
    const country = String(r.country || "").trim()
    out.push({
      name: name, country: country, club: club,
      role: ROLE_OF_SET[set], set: set, roleDetail: String(r.role || "").trim(),
      nationality: country ? (/^(australia|aus|australian)$/i.test(country) ? "Australian" : "Overseas") : "",
      baseRupees: parseBase(r.base)
    })
  })
  warnings.slice(0, 20).forEach(function (w) { console.log("⚠ Players: " + w) })
  return out
}

async function loadFromSheet() {
  const P = CONFIG.PLAYERS
  if (!P.SHEET_ID) return null
  const csv = await fetchCSV(P.SHEET_ID, P.GID)
  if (!csv || csv.trim().charAt(0) === "<") {
    console.log("⚠ Players: could not read the Google Sheet. Share it as 'Anyone with the link can view' and check the gid in config.js")
    return null
  }
  const rows = parseCSV(csv).filter(function (r) { return r.some(function (c) { return String(c).trim() }) })
  const head = (rows[0] || []).map(headerKey)
  const col = function (names) { return head.findIndex(function (h) { return names.indexOf(h) !== -1 }) }
  const iName = col(["playername", "player", "name"]), iRole = col(["role"]), iTeam = col(["team", "club", "franchise"])
  const iBase = col(["baseprice", "base", "baselakhs"]), iCountry = col(["country", "nationality"])
  if (iName === -1 || iRole === -1 || iTeam === -1) {
    console.log("⚠ Players: row 1 of the sheet must contain Player Name, Role and Team")
    return null
  }
  return rows.slice(1).map(function (c) {
    return { name: c[iName], role: c[iRole], team: c[iTeam], base: iBase !== -1 ? c[iBase] : "", country: iCountry !== -1 ? c[iCountry] : "" }
  })
}

async function loadFromScript() {
  if (!appsScriptUrl || appsScriptUrl.indexOf("https://") !== 0) return null
  const sep = appsScriptUrl.indexOf("?") === -1 ? "?" : "&"
  const body = await fetchText(appsScriptUrl + sep + "action=players&token=" + encodeURIComponent(CONFIG.SCRIPT_TOKEN))
  try {
    const d = JSON.parse(body)
    if (d && d.ok && Array.isArray(d.players)) return d.players
  } catch (e) {}
  console.log("⚠ Players: Apps Script did not return a player list (check the URL, token and that the latest version is deployed)")
  return null
}

function prepPool() {
  POOL.forEach(function (p) { p.base = p.baseRupees || CONFIG.DEFAULT_BASE_PRICE })
}

// Returns how many players are loaded. Order: chosen source → other source → last saved copy.
async function loadPool() {
  const order = CONFIG.PLAYERS.SOURCE === "script" ? ["script", "sheet"] : ["sheet", "script"]
  let list = null, via = ""
  for (const src of order) {
    list = src === "script" ? await loadFromScript() : await loadFromSheet()
    if (list && list.length) { via = src === "script" ? "Apps Script" : "Google Sheet"; break }
  }
  if (list && list.length) {
    try { fs.writeFileSync(POOL_CACHE_FILE, JSON.stringify(list)) } catch (e) {}
  } else {
    try {
      list = JSON.parse(fs.readFileSync(POOL_CACHE_FILE, "utf8"))
      via = "last saved copy (players_cache.json)"
    } catch (e) { list = null }
  }
  if (!list || !list.length) { console.log("❌ Players: nothing loaded — the auction has no players!"); return 0 }
  const players = normalizePlayers(list)
  POOL.length = 0
  players.forEach(function (p) { POOL.push(p) })
  prepPool()
  console.log("📋 Players: " + POOL.length + " loaded from " + via)
  return POOL.length
}

// ─── PERSISTENCE (local file + optional MongoDB) ─────────────────────
let db = null
async function initDb() {
  if (!process.env.MONGO_URL) { console.log("💾 Storage: local file (auction_data_bbl.json)"); return }
  try {
    const { MongoClient } = require("mongodb")
    const client = new MongoClient(process.env.MONGO_URL)
    await client.connect()
    db = client.db(process.env.MONGO_DB || "bbl_auction").collection("state")
    console.log("💾 Storage: MongoDB + local file")
  } catch (e) {
    console.log("⚠ MongoDB connection failed, using local file only:", e.message)
  }
}
function snapshot() {
  return {
    season: STATE_ID,
    teamState: teamState,
    soldHistory: soldHistory,
    tradeNominations: tradeNominations,
    unsoldNames: unsoldNames,
    captain: captain,
    replacements: replacements,
    savedAt: new Date().toISOString()
  }
}
function saveData() {
  const data = snapshot()
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)) } catch (e) { console.log("File save error:", e.message) }
  if (db) {
    db.replaceOne({ _id: STATE_ID }, Object.assign({ _id: STATE_ID }, data), { upsert: true })
      .catch(function (e) { console.log("DB save error:", e.message) })
  }
}
async function loadData() {
  let data = null
  try { if (db) data = await db.findOne({ _id: STATE_ID }) } catch (e) { console.log("DB load error:", e.message) }
  if (!data && fs.existsSync(DATA_FILE)) {
    try { data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) } catch (e) { console.log("File load error:", e.message) }
  }
  if (data && data.season !== STATE_ID) {
    console.log("⚠ Ignoring saved data from a different season")
    data = null
  }
  if (!data) { console.log("🆕 No saved data — starting a fresh auction"); return }
  Object.keys(teamState).forEach(function (id) {
    const s = data.teamState && data.teamState[id]
    if (!s) return
    teamState[id].purse = typeof s.purse === "number" ? s.purse : CONFIG.TEAM_PURSE
    teamState[id].players = s.players || []
    recount(teamState[id])
  })
  soldHistory = data.soldHistory || []
  tradeNominations = data.tradeNominations || {}
  unsoldNames = data.unsoldNames || []
  replacements = data.replacements || []
  if (data.captain) {
    captain = Object.assign(blankCaptain(), data.captain)
    captain.picks = captain.picks || {}
    captain.weeks = captain.weeks || []
  }
  console.log("✅ Loaded saved auction (" + soldHistory.length + " sales, " + unsoldNames.length + " unsold, " + captain.weeks.length + " captain weeks)")
}

// ─── GOOGLE APPS SCRIPT (write results back to the sheet) ────────────
function callScript(action, data) {
  if (!appsScriptUrl || appsScriptUrl.indexOf("https://") !== 0) {
    console.log("📄 Sheet sync skipped — APPS_SCRIPT_URL is not set")
    return
  }
  try {
    const body = JSON.stringify(Object.assign({ action: action, token: CONFIG.SCRIPT_TOKEN }, data || {}))
    const u = new URL(appsScriptUrl)
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
    }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        https.get(res.headers.location, function (r2) { readScriptReply(action, r2) })
          .on("error", function (e) { console.log("📄 Sheet sync error:", e.message) })
      } else readScriptReply(action, res)
    })
    req.on("error", function (e) { console.log("📄 Sheet sync error:", e.message) })
    req.end(body)
  } catch (e) { console.log("📄 Sheet sync error:", e.message) }
}

function readScriptReply(action, res) {
  let txt = ""
  res.setEncoding("utf8")
  res.on("data", function (c) { if (txt.length < 3000) txt += c })
  res.on("end", function () {
    if (txt.indexOf('"ok":true') !== -1) console.log("📄 Sheet sync OK → " + action)
    else console.log("📄 Sheet sync FAILED (" + action + ", HTTP " + res.statusCode + "): " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300))
  })
}

function summaryPayload() {
  return {
    teams: Object.keys(teams).map(function (id) {
      const ts = teamState[id]
      return {
        name: teams[id].name, players: ts.players.length, overseas: ts.overseas, purse: ts.purse,
        spent: ts.players.reduce(function (s, p) { return s + (p.soldFor || 0) }, 0),
        squad: ts.players.map(function (p) { return { name: p.name, role: p.role, club: p.club, price: p.soldFor || 0 } })
      }
    })
  }
}

let summaryTimer = null
function syncSummary() {
  clearTimeout(summaryTimer)
  summaryTimer = setTimeout(function () { callScript("updateSummary", summaryPayload()) }, 800)
}

// status: "sold" | "unsold" | "available"
function syncSheet(name, teamId, amount, status) {
  // The Apps Script finds a player row by name only. When two players share a name (the two Tom Rogers),
  // do not touch the sheet row, because it could change the wrong one. The sheet is edited by hand for these.
  const sameName = POOL.filter(function (p) { return key(p.name) === key(name) }).length
  if (sameName > 1) { syncSummary(); return }
  callScript("updatePlayer", { name: name, soldTo: teamId && teams[teamId] ? teams[teamId].name : "", amount: amount || 0, status: status })
  syncSummary()
}

// ─── FANTASY POINTS (calculated in the Google Sheet) ─────────────────
// PlayerPoints tab: Player | Club | Owner | Cricinfo name | Matches | Base points
// TeamTotals tab:   Team | Players | Base points | Captain bonus | Total points | Captain (latest)
function num(v) { const n = parseFloat(String(v == null ? "" : v).replace(/,/g, "")); return isNaN(n) ? null : n }

let pointsCache = { at: 0, points: {} }
async function getPlayerPoints() {
  const P = CONFIG.POINTS
  if (!P.SHEET_ID || !P.PLAYER_GID) return {}
  if (Date.now() - pointsCache.at < P.CACHE_SECONDS * 1000) return pointsCache.points
  const csv = await fetchCSV(P.SHEET_ID, P.PLAYER_GID)
  if (!csv || csv.trim().charAt(0) === "<") return pointsCache.points
  const rows = parseCSV(csv).slice(1)
  const points = {}, seenName = {}
  rows.forEach(function (c) {
    const name = String(c[0] || "").trim(), val = num(c[5])
    if (!name || val === null) return
    const code = clubCode(c[1])
    points[key(name) + "|" + code] = val          // exact: name + club
    seenName[key(name)] = (seenName[key(name)] || 0) + 1
    points[key(name)] = val                        // fallback: name only
  })
  // A name used by two players (two Tom Rogers) must never fall back to the wrong one
  Object.keys(seenName).forEach(function (k) { if (seenName[k] > 1) delete points[k] })
  pointsCache = { at: Date.now(), points: points }
  return points
}

let totalsCache = { at: 0, totals: {} }
async function getTeamTotals() {
  const P = CONFIG.POINTS
  if (!P.SHEET_ID || !P.TEAM_GID) return {}
  if (Date.now() - totalsCache.at < P.CACHE_SECONDS * 1000) return totalsCache.totals
  const csv = await fetchCSV(P.SHEET_ID, P.TEAM_GID)
  if (!csv || csv.trim().charAt(0) === "<") return totalsCache.totals
  const totals = {}
  parseCSV(csv).slice(1).forEach(function (c) {
    const name = String(c[0] || "").trim(), total = num(c[4])
    if (!name || total === null) return
    totals[key(name)] = { base: num(c[2]) || 0, bonus: num(c[3]) || 0, total: total }
  })
  totalsCache = { at: Date.now(), totals: totals }
  return totals
}

// ─── WEEKLY CAPTAIN ──────────────────────────────────────────────────
function lastWeek() { return captain.weeks.length ? captain.weeks[captain.weeks.length - 1] : null }
// club is optional but needed when a team owns two players with the same name (the two Tom Rogers)
function squadEntryOf(teamId, name, club) {
  const ts = teamState[teamId]
  if (!ts) return null
  const same = ts.players.filter(function (p) { return key(p.name) === key(name) })
  if (same.length > 1 && club) return same.find(function (p) { return p.club === club }) || null
  return same[0] || null
}
// { teamId: playerName } for the captains locked in at the last close
function currentCaptainNames() {
  const out = {}, w = lastWeek()
  if (w) Object.keys(w.captains).forEach(function (id) { out[id] = w.captains[id].player })
  return out
}
// { teamId: { player, club, carried } }, used to show the C badge on squads
function currentCaptainInfo() {
  const out = {}, w = lastWeek()
  if (w) Object.keys(w.captains).forEach(function (id) { out[id] = w.captains[id] })
  return out
}
function isCurrentCaptain(teamId, playerName, club) {
  const w = lastWeek()
  const c = w && w.captains[teamId]
  return !!c && key(c.player) === key(playerName) && (!club || !c.club || c.club === club)
}
function captainStatus() {
  return { open: captain.open, week: captain.week, openedAt: captain.openedAt, submitted: Object.keys(captain.picks) }
}
function publicHistory() {
  return captain.weeks.map(function (w) {
    return { week: w.week, openedAt: w.openedAt, lockedAt: w.lockedAt, captains: w.captains }
  }).reverse()
}
function syncCaptains(week) {
  const rows = []
  Object.keys(week.captains).forEach(function (id) {
    const c = week.captains[id]
    rows.push({ team: teams[id].name, captain: c.player, club: clubs[c.club] ? clubs[c.club].name : "", carried: !!c.carried })
  })
  callScript("updateCaptains", { week: week.week, openedAt: week.openedAt, lockedAt: week.lockedAt, rows: rows })
}
function broadcastCaptain() {
  io.emit("captainUpdate", captainStatus())
}

// ─── AUCTION ENGINE ──────────────────────────────────────────────────
function clearTimer() { clearInterval(interval); interval = null }

function broadcastAll() {
  io.emit("auctionUpdate", auction)
  io.emit("teamUpdate", teamState)
  io.emit("historyUpdate", soldHistory.slice(-30).reverse())
}

function startTimer(seconds) {
  clearTimer()
  timer = seconds
  auction.status = "running"
  auction.timerMax = seconds
  io.emit("auctionUpdate", auction)
  io.emit("timerUpdate", timer)
  interval = setInterval(function () {
    timer--
    io.emit("timerUpdate", timer)
    if (timer <= 0) { clearTimer(); finishAuction() }
  }, 1000)
}

function finishAuction() {
  const p = auction.player
  if (!p) return
  const queued = sets[auction.setName] && sets[auction.setName][currentPlayerIndex]

  if (auction.bidTeam && teamState[auction.bidTeam]) {
    const ts = teamState[auction.bidTeam]
    ts.purse -= auction.bid
    ts.players.push(squadEntry(p, auction.bid))
    recount(ts)
    setUnsold(p.name, false)
    if (queued) { queued.sold = true; queued.soldTo = auction.bidTeam; queued.soldFor = auction.bid }
    soldHistory.push({
      player: p.name, role: p.role, club: p.club, set: auction.setName,
      team: auction.bidTeam, teamName: teams[auction.bidTeam].name,
      amount: auction.bid, amountStr: fmt(auction.bid), at: new Date().toISOString()
    })
    auction.status = "sold"
    auction.result = { status: "sold", player: p.name, team: auction.bidTeam, teamName: teams[auction.bidTeam].name, bid: auction.bid, bidStr: fmt(auction.bid) }
    syncSheet(p.name, auction.bidTeam, auction.bid, "sold")
  } else {
    setUnsold(p.name, true)
    if (queued) queued.unsold = true
    auction.status = "unsold"
    auction.result = { status: "unsold", player: p.name }
    syncSheet(p.name, null, 0, "unsold")
  }
  broadcastAll()
  io.emit("auctionResult", auction.result)
  saveData()
}

// ─── AUTH HELPERS ────────────────────────────────────────────────────
function requireTeam(req, res, next) {
  if (!req.session.teamId || !teams[req.session.teamId]) return res.redirect("/")
  req.teamId = req.session.teamId
  next()
}
function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) return res.status(403).json({ error: "Unauthorized" })
  next()
}

// ─── PUBLIC & TEAM PAGES ─────────────────────────────────────────────
app.get("/", function (req, res) {
  res.render("index", { teams: publicTeams, poolSize: POOL.length })
})

app.get("/team/:id", function (req, res) {
  const id = req.params.id
  if (!teams[id]) return res.redirect("/")
  res.render("team-login", { team: publicTeams[id], id: id, error: null })
})

app.post("/team/:id", function (req, res) {
  const id = req.params.id
  if (!teams[id]) return res.redirect("/")
  req.session.regenerate(function () {
    req.session.teamId = id
    req.session.isAdmin = false
    req.session.save(function () { res.redirect("/dashboard") })
  })
})

app.get("/dashboard", requireTeam, function (req, res) {
  res.render("dashboard", { team: publicTeams[req.teamId], teamId: req.teamId })
})

app.get("/myteam", requireTeam, function (req, res) {
  res.render("myteam", { team: publicTeams[req.teamId], teamId: req.teamId, myState: teamState[req.teamId] })
})

app.get("/allteams", requireTeam, function (req, res) {
  res.render("allteams", { team: publicTeams[req.teamId], teamId: req.teamId, allTeamState: teamState })
})

app.get("/trade", requireTeam, function (req, res) {
  res.render("trade", {
    team: publicTeams[req.teamId],
    teamId: req.teamId,
    myPlayers: teamState[req.teamId].players,
    nomination: tradeNominations[req.teamId] || null
  })
})

app.get("/leaderboard", function (req, res) {
  const id = req.session.teamId
  res.render("leaderboard", { team: id && publicTeams[id] ? publicTeams[id] : null, teamId: id || null })
})

app.get("/logout", function (req, res) { req.session.destroy(function () { res.redirect("/") }) })

// ─── TRADES (team side) ──────────────────────────────────────────────
app.post("/trade/nominate", requireTeam, function (req, res) {
  const teamId = req.teamId
  const existing = tradeNominations[teamId]
  if (existing && existing.status === "pending") return res.json({ error: "You already have a pending nomination" })
  const p = teamState[teamId].players.find(function (x) { return key(x.name) === key(req.body.playerName) && (!req.body.club || x.club === req.body.club) })
  if (!p) return res.json({ error: "Player not in your squad" })
  if (isCurrentCaptain(teamId, p.name, p.club)) return res.json({ error: p.name + " is your current captain and cannot be traded until the next captain window closes" })
  if (captain.open && captain.picks[teamId] && key(captain.picks[teamId].player) === key(p.name) && captain.picks[teamId].club === p.club) return res.json({ error: p.name + " is your captain pick for this window and cannot be traded" })
  tradeNominations[teamId] = {
    teamId: teamId,
    teamName: teams[teamId].name,
    playerName: p.name,
    playerRole: p.role,
    playerClub: p.club,
    pricePaid: p.soldFor,
    askingPrice: String(req.body.askingPrice || "").slice(0, 60) || "Open",
    wantedPlayer: String(req.body.wantedPlayer || "").slice(0, 80),
    notes: String(req.body.notes || "").slice(0, 300),
    status: "pending",
    submittedAt: new Date().toISOString()
  }
  saveData()
  io.emit("tradesUpdate")
  io.emit("systemMessage", "🔄 Trade nomination: " + teams[teamId].name + " offers " + p.name)
  res.json({ success: true })
})

app.post("/trade/cancel", requireTeam, function (req, res) {
  const n = tradeNominations[req.teamId]
  if (n && n.status === "pending") { delete tradeNominations[req.teamId]; saveData(); io.emit("tradesUpdate") }
  res.json({ success: true })
})

// ─── CAPTAIN (team side) ─────────────────────────────────────────────
app.get("/captain", requireTeam, function (req, res) {
  res.render("captain", { team: publicTeams[req.teamId], teamId: req.teamId })
})

// Other teams' picks stay hidden while the window is open; only who has submitted is shown
app.get("/api/captain", requireTeam, function (req, res) {
  const id = req.teamId
  const w = lastWeek()
  const mine = captain.picks[id] || null
  const cur = w && w.captains[id] ? w.captains[id] : null
  res.json({
    open: captain.open, week: captain.week, openedAt: captain.openedAt,
    squad: teamState[id].players.map(function (p) { return { name: p.name, role: p.role, club: p.club, country: p.country, nationality: p.nationality } }),
    myPick: mine ? { player: mine.player, club: mine.club } : null,
    current: cur ? { week: w.week, player: cur.player, club: cur.club, carried: !!cur.carried } : null,
    submitted: Object.keys(captain.picks),
    history: publicHistory()
  })
})

app.post("/captain/pick", requireTeam, function (req, res) {
  if (!captain.open) return res.json({ error: "The captain window is closed" })
  const p = squadEntryOf(req.teamId, req.body.playerName, req.body.club)
  if (!p) return res.json({ error: "That player is not in your squad" })
  const first = !captain.picks[req.teamId]
  captain.picks[req.teamId] = { player: p.name, club: p.club, at: new Date().toISOString() }
  saveData()
  broadcastCaptain()
  io.emit("systemMessage", "⭐ " + teams[req.teamId].name + (first ? " has picked a captain" : " changed their captain pick"))
  res.json({ success: true, player: p.name })
})

// ─── CAPTAIN (admin side) ────────────────────────────────────────────
app.get("/admin/captain/status", requireAdmin, function (req, res) {
  const w = lastWeek()
  res.json({
    open: captain.open, week: captain.week, openedAt: captain.openedAt,
    picks: captain.picks,
    current: w ? w.captains : {},
    currentWeek: w ? w.week : null,
    teams: Object.keys(teams).map(function (id) {
      return { id: id, name: teams[id].name, squad: teamState[id].players.map(function (p) { return { name: p.name, club: p.club } }) }
    }),
    history: publicHistory()
  })
})

app.post("/admin/captain/open", requireAdmin, function (req, res) {
  if (captain.open) return res.json({ error: "A captain window is already open" })
  const prev = lastWeek()
  captain.open = true
  captain.week = (prev ? prev.week : 0) + 1
  captain.openedAt = new Date().toISOString()
  captain.picks = {}
  saveData()
  broadcastCaptain()
  io.emit("systemMessage", "⭐ Captain window is OPEN for week " + captain.week + ". Pick your captain on the Captain tab.")
  res.json({ success: true, week: captain.week })
})

// Locks the picks. A team with no valid pick keeps its previous captain.
app.post("/admin/captain/close", requireAdmin, function (req, res) {
  if (!captain.open) return res.json({ error: "No captain window is open" })
  const prev = lastWeek()
  const captains = {}, carried = [], without = []
  Object.keys(teams).forEach(function (id) {
    const pick = captain.picks[id]
    const prevC = prev && prev.captains[id]
    if (pick && squadEntryOf(id, pick.player, pick.club)) {
      captains[id] = { player: pick.player, club: pick.club, carried: false }
    } else if (prevC && squadEntryOf(id, prevC.player, prevC.club)) {
      captains[id] = { player: prevC.player, club: prevC.club, carried: true }
      carried.push(teams[id].name)
    } else {
      without.push(teams[id].name)
    }
  })
  const week = { week: captain.week, openedAt: captain.openedAt, lockedAt: new Date().toISOString(), captains: captains }
  captain.weeks.push(week)
  captain.open = false
  captain.picks = {}
  saveData()
  syncCaptains(week)
  broadcastCaptain()
  io.emit("systemMessage", "⭐ Captains are locked for week " + week.week)
  res.json({ success: true, week: week.week, carried: carried, without: without })
})

// Undo the last lock: take the last week out of the history and reopen its window with the
// same picks. Close it again to lock it, or Cancel it to go back to the previous captains.
app.post("/admin/captain/revert", requireAdmin, function (req, res) {
  if (captain.open) return res.json({ error: "A window is open. Close or cancel it first, then undo the last lock" })
  const w = captain.weeks.pop()
  if (!w) return res.json({ error: "There is no locked week to undo" })
  captain.open = true
  captain.week = w.week
  captain.openedAt = w.openedAt
  captain.picks = {}
  Object.keys(w.captains).forEach(function (id) {
    const c = w.captains[id]
    if (!c.carried) captain.picks[id] = { player: c.player, club: c.club, at: w.lockedAt }
  })
  saveData()
  callScript("removeCaptains", { week: w.week })
  broadcastCaptain()
  io.emit("systemMessage", "⭐ The captain lock for week " + w.week + " was undone. The window is open again.")
  res.json({ success: true, week: w.week })
})

// Throw away the open window (nothing is locked, the week number is not used up)
app.post("/admin/captain/cancel", requireAdmin, function (req, res) {
  if (!captain.open) return res.json({ error: "No captain window is open" })
  captain.open = false
  captain.picks = {}
  saveData()
  broadcastCaptain()
  io.emit("systemMessage", "Captain window cancelled")
  res.json({ success: true })
})

// Admin picks for a team while the window is open
app.post("/admin/captain/set", requireAdmin, function (req, res) {
  if (!captain.open) return res.json({ error: "Open a captain window first" })
  if (!teams[req.body.teamId]) return res.json({ error: "Team not found" })
  const p = squadEntryOf(req.body.teamId, req.body.playerName, req.body.club)
  if (!p) return res.json({ error: "That player is not in the team's squad" })
  captain.picks[req.body.teamId] = { player: p.name, club: p.club, at: new Date().toISOString(), byAdmin: true }
  saveData()
  broadcastCaptain()
  res.json({ success: true })
})

// ─── ADMIN ───────────────────────────────────────────────────────────
app.get("/admin", function (req, res) {
  if (!req.session.isAdmin) return res.render("admin-login", { error: null })
  const viewSet = sets[req.query.set] ? req.query.set : (currentSet || SET_NAMES[0])
  const setsInfo = SET_NAMES.map(function (name) {
    const l = sets[name]
    return {
      name: name,
      total: l.length,
      sold: l.filter(function (p) { return p.sold }).length,
      unsold: l.filter(function (p) { return p.unsold }).length,
      remaining: l.filter(function (p) { return !p.sold && !p.unsold }).length
    }
  })
  res.render("admin", {
    teamState: teamState, sets: sets, setsInfo: setsInfo, currentSet: currentSet, viewSet: viewSet,
    currentPlayerIndex: currentPlayerIndex, soldHistory: soldHistory, appsScriptUrl: appsScriptUrl,
    poolList: POOL.map(function (p) { return { name: p.name, role: p.role, country: p.country, club: p.club } })
  })
})

app.post("/admin/login", function (req, res) {
  if ((req.body.password || "") !== CONFIG.ADMIN_PASSWORD) return res.render("admin-login", { error: "Wrong admin password" })
  req.session.regenerate(function () {
    req.session.isAdmin = true
    req.session.save(function () { res.redirect("/admin") })
  })
})

app.get("/admin/logout", function (req, res) { req.session.destroy(function () { res.redirect("/admin") }) })

app.post("/admin/start-set", requireAdmin, function (req, res) {
  const name = req.body.setName
  if (!sets[name]) return res.json({ error: "Invalid set" })
  if (auction.status === "running") return res.json({ error: "Finish the current player first" })
  currentSet = name
  currentPlayerIndex = -1
  io.emit("systemMessage", "🎯 Starting the " + name + " set!")
  res.json({ success: true })
})

app.post("/admin/next-player", requireAdmin, function (req, res) {
  const name = req.body.setName || currentSet
  if (!sets[name]) return res.json({ error: "Select a set first" })
  if (auction.status === "running") return res.json({ error: "Timer is running — pause or let it finish" })
  if (auction.status === "paused" && auction.bidTeam) return res.json({ error: "This player has a live bid — press START to resume or RESTART BID" })
  clearTimer()
  if (name !== currentSet) { currentSet = name; currentPlayerIndex = -1 }
  const list = sets[name]
  let i = currentPlayerIndex + 1
  while (i < list.length && (list[i].sold || list[i].unsold)) i++
  if (i >= list.length) {
    io.emit("systemMessage", "✅ All players in " + name + " are done!")
    return res.json({ done: true, setName: name })
  }
  currentPlayerIndex = i
  const p = list[i]
  auction = Object.assign(blankAuction(), { player: p, bid: p.base, setName: name, setIndex: i })
  io.emit("auctionUpdate", auction)
  io.emit("timerUpdate", 0)
  io.emit("systemMessage", "Next up: " + p.name + " (" + p.role + ") — Base " + fmt(p.base))
  res.json({ success: true, player: p.name, role: p.role })
})

app.post("/admin/start-timer", requireAdmin, function (req, res) {
  if (!auction.player) return res.json({ error: "No player selected — press NEXT" })
  if (auction.status === "sold" || auction.status === "unsold") return res.json({ error: "This player is finished — press NEXT" })
  startTimer(CONFIG.TIMER_SECONDS)
  res.json({ success: true })
})

app.post("/admin/pause", requireAdmin, function (req, res) {
  if (auction.status !== "running") return res.json({ error: "Nothing is running" })
  clearTimer()
  auction.status = "paused"
  io.emit("auctionUpdate", auction)
  io.emit("timerUpdate", timer)
  res.json({ success: true })
})

app.post("/admin/mark-unsold", requireAdmin, function (req, res) {
  if (!auction.player || auction.status === "sold" || auction.status === "unsold") return res.json({ error: "No active player" })
  clearTimer()
  const queued = sets[currentSet] && sets[currentSet][currentPlayerIndex]
  if (queued) queued.unsold = true
  setUnsold(auction.player.name, true)
  auction.status = "unsold"
  auction.result = { status: "unsold", player: auction.player.name }
  io.emit("auctionUpdate", auction)
  io.emit("auctionResult", auction.result)
  syncSheet(auction.player.name, null, 0, "unsold")
  saveData()
  res.json({ success: true })
})

app.post("/admin/restart-bid", requireAdmin, function (req, res) {
  if (!auction.player) return res.json({ error: "No player selected" })
  clearTimer()
  Object.assign(auction, { bid: auction.player.base, bidTeam: null, bidTeamName: null, status: "waiting", result: null })
  io.emit("auctionUpdate", auction)
  io.emit("timerUpdate", 0)
  io.emit("systemMessage", "🔄 Bidding restarted for " + auction.player.name)
  res.json({ success: true, player: auction.player.name })
})

app.post("/admin/reshuffle-set", requireAdmin, function (req, res) {
  const name = req.body.setName
  if (!sets[name]) return res.json({ error: "Set not found" })
  if (auction.status === "running") return res.json({ error: "Wait for the timer to finish" })
  sets[name] = shuffle(sets[name])
  if (name === currentSet) currentPlayerIndex = -1
  res.json({ success: true })
})

// Bring unsold players of a set back into the queue
app.post("/admin/requeue-unsold", requireAdmin, function (req, res) {
  const name = req.body.setName || currentSet
  if (!sets[name]) return res.json({ error: "Pick a set first" })
  if (auction.status === "running") return res.json({ error: "Wait for the timer to finish" })
  let count = 0
  sets[name].forEach(function (p) {
    if (p.unsold && !p.sold) { p.unsold = false; setUnsold(p.name, false); syncSheet(p.name, null, 0, "available"); count++ }
  })
  if (name === currentSet) currentPlayerIndex = -1
  saveData()
  res.json({ success: true, count: count })
})

// Re-read the player list from the Google Sheet (sold/unsold players stay as they are)
app.post("/admin/reload-players", requireAdmin, async function (req, res) {
  if (auction.player && auction.status !== "sold" && auction.status !== "unsold") return res.json({ error: "Finish the current player first" })
  const n = await loadPool()
  if (!n) return res.json({ error: "Could not load players — check the server log" })
  buildSets()
  syncSetStatus()
  currentPlayerIndex = -1
  io.emit("systemMessage", "Player list reloaded (" + n + " players)")
  res.json({ success: true, count: n })
})

app.post("/admin/reset-auction", requireAdmin, function (req, res) {
  clearTimer()
  initTeamState()
  buildSets()
  soldHistory = []
  tradeNominations = {}
  unsoldNames = []
  replacements = []
  captain = blankCaptain()
  currentSet = null
  currentPlayerIndex = -1
  auction = blankAuction()
  broadcastAll()
  io.emit("timerUpdate", 0)
  io.emit("tradesUpdate")
  io.emit("systemMessage", "Auction has been reset!")
  callScript("resetAll", {})
  syncSummary()
  saveData()
  res.json({ success: true })
})

app.post("/admin/set-apps-script", requireAdmin, function (req, res) {
  appsScriptUrl = String(req.body.url || "").trim()
  res.json({ success: true })
})

app.post("/admin/manual-correction", requireAdmin, function (req, res) {
  const b = req.body
  const ts = teamState[b.teamId]
  if (!ts) return res.json({ error: "Team not found" })

  if (b.action === "set-purse") {
    const purse = parseInt(b.purse, 10)
    if (isNaN(purse) || purse < 0) return res.json({ error: "Enter a valid purse" })
    ts.purse = purse
  } else if (b.action === "remove-player") {
    const idx = ts.players.findIndex(function (p) { return key(p.name) === key(b.playerName) && (!b.playerClub || p.club === b.playerClub) })
    if (idx === -1) return res.json({ error: "Player not in this team" })
    const p = ts.players.splice(idx, 1)[0]
    ts.purse += p.soldFor || 0
    setUnsold(p.name, false)
    // If another team still owns this player, leave the sheet row alone
    if (findOwner(p.name, p.club)) syncSummary()
    else syncSheet(p.name, null, 0, "available")
  } else if (b.action === "add-player") {
    const name = String(b.playerName || "").trim()
    if (!name) return res.json({ error: "Enter a player name" })
    // The same player may belong to more than one team. Only block adding him twice to the same team.
    const dup = ts.players.some(function (p) { return key(p.name) === key(name) && (!b.playerClub || !p.club || p.club === b.playerClub) })
    if (dup) return res.json({ error: name + " is already in " + teams[b.teamId].name })
    const sharedWith = findOwner(name, b.playerClub)
    const amt = Math.max(0, parseInt(b.playerAmt, 10) || 0)
    const pool = findPoolPlayer(name, b.playerClub) || findPoolPlayer(name)
    let entry
    if (pool) entry = squadEntry(pool, amt)
    else {
      const country = String(b.playerCountry || "Australia").trim() || "Australia"
      entry = {
        name: name, role: b.playerRole || "Batter", country: country,
        nationality: country.toLowerCase() === "australia" ? "Australian" : "Overseas",
        club: clubs[b.playerClub] ? b.playerClub : "", soldFor: amt
      }
    }
    ts.players.push(entry)
    ts.purse -= amt
    setUnsold(entry.name, false)
    // A shared player already has a row per team in the sheet, so do not overwrite the first row's "Sold To"
    if (sharedWith) syncSummary()
    else syncSheet(entry.name, b.teamId, amt, "sold")
  } else {
    return res.json({ error: "Unknown action" })
  }

  recount(ts)
  syncSetStatus()
  io.emit("teamUpdate", teamState)
  saveData()
  syncSummary()
  res.json({ success: true })
})

// Replace a player with another one (injury or swap). The swap counts from the moment the admin presses
// the button. No purse change: the new player takes the old player's price. The sheet's Replacements tab
// gets a row, and the sheet then splits the points by period.
app.post("/admin/replace-player", requireAdmin, function (req, res) {
  const b = req.body
  const ts = teamState[b.teamId]
  if (!ts) return res.json({ error: "Team not found" })
  const outName = String(b.outName || "").trim(), inName = String(b.inName || "").trim()
  if (!outName) return res.json({ error: "Pick the player going out" })
  if (!inName) return res.json({ error: "Enter the replacement player" })
  const idx = ts.players.findIndex(function (p) { return key(p.name) === key(outName) && (!b.outClub || p.club === b.outClub) })
  if (idx === -1) return res.json({ error: outName + " is not in " + teams[b.teamId].name })
  const out = ts.players[idx]
  if (!clubs[out.club]) return res.json({ error: outName + " has no club set, so the sheet cannot match him. Remove him and add him again with his club." })
  const inClub = clubs[b.inClub] ? b.inClub : ""
  if (!inClub) return res.json({ error: "Pick the club of the replacement player" })
  if (ts.players.some(function (p) { return key(p.name) === key(inName) && p.club === inClub })) return res.json({ error: inName + " is already in " + teams[b.teamId].name })

  const pool = findPoolPlayer(inName, inClub)
  let entry
  if (pool) entry = squadEntry(pool, out.soldFor || 0)
  else {
    const country = String(b.inCountry || "Australia").trim() || "Australia"
    entry = {
      name: inName, role: b.inRole || "Batter", country: country,
      nationality: country.toLowerCase() === "australia" ? "Australian" : "Overseas",
      club: inClub, soldFor: out.soldFor || 0
    }
  }
  ts.players[idx] = entry
  recount(ts)
  setUnsold(entry.name, false)

  // The outgoing player cannot stay a pending captain pick or a pending trade offer
  const pk = captain.picks[b.teamId]
  if (captain.open && pk && key(pk.player) === key(out.name) && pk.club === out.club) { delete captain.picks[b.teamId]; broadcastCaptain() }
  const nom = tradeNominations[b.teamId]
  if (nom && nom.status === "pending" && key(nom.playerName) === key(out.name)) { delete tradeNominations[b.teamId]; io.emit("tradesUpdate") }
  const wasCaptain = isCurrentCaptain(b.teamId, out.name, out.club)

  const at = new Date().toISOString()
  replacements.push({ at: at, teamId: b.teamId, team: teams[b.teamId].name, out: out.name, outClub: out.club, in: entry.name, inClub: entry.club })
  callScript("addReplacement", {
    team: teams[b.teamId].name,
    outName: out.name, outClub: clubs[out.club].name,
    inName: entry.name, inClub: clubs[entry.club] ? clubs[entry.club].name : "",
    effective: at, note: "Added from the website"
  })
  syncSetStatus()
  io.emit("teamUpdate", teamState)
  io.emit("systemMessage", "🔁 Replacement: " + out.name + " out, " + entry.name + " in for " + teams[b.teamId].name)
  saveData()
  syncSummary()
  res.json({ success: true, at: at, wasCaptain: wasCaptain })
})

app.get("/admin/replacements", requireAdmin, function (req, res) {
  res.json({ replacements: replacements.slice().reverse() })
})

app.post("/admin/trade-player", requireAdmin, function (req, res) {
  const fromTeam = req.body.fromTeam, toTeam = req.body.toTeam
  const from = teamState[fromTeam], to = teamState[toTeam]
  if (!from || !to) return res.json({ error: "Pick both teams" })
  if (fromTeam === toTeam) return res.json({ error: "From and To must be different teams" })
  const idx = from.players.findIndex(function (p) { return key(p.name) === key(req.body.playerName) && (!req.body.club || p.club === req.body.club) })
  if (idx === -1) return res.json({ error: "Player not found in " + teams[fromTeam].name })
  if (isCurrentCaptain(fromTeam, from.players[idx].name, from.players[idx].club)) return res.json({ error: from.players[idx].name + " is the current captain of " + teams[fromTeam].name + ". Open a captain window and change the captain first." })
  const amt = Math.max(0, parseInt(req.body.tradeAmt, 10) || 0)

  const p = from.players.splice(idx, 1)[0]
  from.purse += amt
  to.players.push(Object.assign({}, p, { soldFor: amt }))
  to.purse -= amt
  recount(from); recount(to); syncSetStatus()

  const nom = tradeNominations[fromTeam]
  if (nom && key(nom.playerName) === key(p.name)) {
    nom.status = "approved"
    nom.tradedTo = teams[toTeam].name
    nom.tradeAmount = amt
  }
  saveData()
  syncSheet(p.name, toTeam, amt, "sold")
  io.emit("teamUpdate", teamState)
  io.emit("tradesUpdate")
  io.emit("systemMessage", "🔄 TRADE: " + p.name + " → " + teams[toTeam].name + " for " + fmt(amt))
  res.json({ success: true, player: p.name, to: teams[toTeam].name })
})

app.get("/admin/trade-nominations", requireAdmin, function (req, res) {
  res.json({ nominations: tradeNominations })
})

app.post("/admin/trade-decision", requireAdmin, function (req, res) {
  const n = tradeNominations[req.body.teamId]
  if (!n) return res.json({ error: "Nomination not found" })
  if (req.body.decision === "reject") {
    n.status = "rejected"
    n.reason = String(req.body.reason || "").trim() || "Rejected by admin"
    saveData()
    io.emit("tradesUpdate")
    io.emit("systemMessage", "❌ Trade rejected: " + n.playerName)
  }
  res.json({ success: true })
})

// ─── API ─────────────────────────────────────────────────────────────
app.get("/api/player-points", async function (req, res) {
  try {
    const points = await getPlayerPoints()
    res.json({ points: points, captains: currentCaptainInfo(), count: Object.keys(points).length })
  } catch (e) { res.json({ points: {}, captains: currentCaptainInfo(), error: e.message }) }
})

app.get("/api/team-state", function (req, res) {
  const state = {}
  Object.keys(teams).forEach(function (id) {
    state[id] = { name: teams[id].name, purse: teamState[id].purse, players: teamState[id].players, overseas: teamState[id].overseas }
  })
  res.json(state)
})

// Points for one squad player: exact name + club first, then name only
function playerPts(points, p) {
  const k = key(p.name)
  const v = points[k + "|" + (p.club || "")]
  return typeof v === "number" ? v : (typeof points[k] === "number" ? points[k] : 0)
}

// Team numbers come from the sheet's TeamTotals tab (base + captain bonus). If that tab cannot be
// read, base points are added up from PlayerPoints and the bonus shows as 0.
app.get("/api/leaderboard", async function (req, res) {
  let points = {}, totals = {}
  try { points = await getPlayerPoints() } catch (e) {}
  try { totals = await getTeamTotals() } catch (e) {}
  const hasPoints = Object.keys(totals).length > 0 || Object.keys(points).length > 0
  const caps = currentCaptainNames()
  const rows = Object.keys(teams).map(function (id) {
    const ts = teamState[id]
    const t = totals[key(teams[id].name)]
    const sum = ts.players.reduce(function (s, p) { return s + playerPts(points, p) }, 0)
    const base = t ? t.base : sum
    const bonus = t ? t.bonus : 0
    const total = t ? t.total : sum
    return {
      id: id, name: teams[id].name, short: teams[id].short, color: teams[id].color,
      base: Math.round(base * 100) / 100, bonus: Math.round(bonus * 100) / 100,
      points: Math.round(total * 100) / 100, captain: caps[id] || null,
      purse: ts.purse, playerCount: ts.players.length, overseas: ts.overseas
    }
  }).sort(function (a, b) { return (b.points - a.points) || (b.playerCount - a.playerCount) || (b.purse - a.purse) })
  const top = rows.length ? rows[0].points : 0
  rows.forEach(function (r) { r.gap = Math.round((r.points - top) * 100) / 100 })
  res.json({ teams: rows, hasPoints: hasPoints })
})

// ─── LIVE BIDDING (Socket.io) ────────────────────────────────────────
io.on("connection", function (socket) {
  socket.emit("auctionUpdate", auction)
  socket.emit("teamUpdate", teamState)
  socket.emit("timerUpdate", timer)
  socket.emit("historyUpdate", soldHistory.slice(-30).reverse())

  socket.on("bid", function (data) {
    const sess = socket.request.session
    const teamId = sess && sess.teamId
    const ts = teamId && teamState[teamId]
    if (!ts) return socket.emit("bidError", "Please log in to your team first")
    if (auction.status !== "running" || !auction.player) return socket.emit("bidError", "Bidding is closed right now")
    const amount = parseInt(data && data.amount, 10)
    const isBase = amount === 0   // 0 = bid exactly the base price
    if (!isBase && CONFIG.BID_STEPS.indexOf(amount) === -1) return socket.emit("bidError", "Invalid bid amount")
    if (isBase && auction.bidTeam) return socket.emit("bidError", "Someone already opened the bidding")
    if (auction.bidTeam === teamId) return socket.emit("bidError", "You already have the highest bid")
    if (ts.players.length >= CONFIG.MAX_PLAYERS) return socket.emit("bidError", "Squad full — max " + CONFIG.MAX_PLAYERS + " players")
    if (CONFIG.MAX_OVERSEAS > 0 && auction.player.nationality === "Overseas" && ts.overseas >= CONFIG.MAX_OVERSEAS) return socket.emit("bidError", "Overseas limit reached (" + CONFIG.MAX_OVERSEAS + ")")
    const newBid = auction.bid + amount
    if (newBid > ts.purse) return socket.emit("bidError", "Not enough purse — you have " + fmt(ts.purse))

    auction.bid = newBid
    auction.bidTeam = teamId
    auction.bidTeamName = teams[teamId].name
    io.emit("newBid", { team: teamId, teamName: teams[teamId].name, amount: newBid, amountStr: fmt(newBid) })
    startTimer(CONFIG.BID_TIMER_SECONDS)
  })
})

// ─── START ───────────────────────────────────────────────────────────
async function boot() {
  initTeamState()
  await loadPool()
  buildSets()
  await initDb()
  await loadData()
  syncSetStatus()
  server.listen(PORT, function () {
    console.log("🏏 " + CONFIG.TITLE + " Auction running on http://localhost:" + PORT)
    console.log("   " + POOL.length + " players in pool • Admin panel: /admin")
  })
}
boot()
