// ════════════════════════════════════════════════════════════════
//  BBL 2026-27 FRIENDS AUCTION — SETTINGS
// ════════════════════════════════════════════════════════════════
const CR = 10000000 // 1 Crore
const L = 100000    // 1 Lakh

function pass(id, fallback) { return process.env["PASS_" + id.toUpperCase()] || fallback }

module.exports = {
  TITLE: "BBL 2026-27",
  SUBTITLE: "Big Bash League • Friendly Auction",

  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "Strix",

  // ── Auction rules ──
  TEAM_PURSE: 100 * CR,
  MIN_PLAYERS: 12,
  MAX_PLAYERS: 18,
  MAX_OVERSEAS: 0,                          // 0 = no limit
  DEFAULT_BASE_PRICE: 20 * L,               // used when "Base price" is empty in the sheet
  BID_STEPS: [10 * L, 20 * L, 50 * L, 1 * CR],
  TIMER_SECONDS: 10,
  BID_TIMER_SECONDS: 10,

  // ── PLAYER POOL: loaded automatically from your Google Sheet ──
  // Sheet must be shared "Anyone with the link can view".
  // Columns (row 1 = header): Player Name | Role | Team | Base price   (optional: Country)
  // Base price: a number means Lakhs (50 = ₹50 L). You can also type "1.5 Cr".
  PLAYERS: {
    SOURCE: "sheet",                        // "sheet" = read the sheet directly, "script" = ask the Apps Script
    SHEET_ID: process.env.PLAYERS_SHEET_ID || "1cLWlSHU_dqtr3F30PiOFUDlyn84oc2pXrE1H4x1XQls",
    GID: process.env.PLAYERS_GID || "2034327622"
  },
  UNKNOWN_ROLE_SET: "All-Rounders",         // where players with role "Unknown" go

  // ── Fantasy points ──
  // Everything is calculated inside the Google Sheet "Copy of BBL 2026":
  //   PlayerPoints tab = base points per player, TeamTotals tab = base + captain bonus per team.
  // The sheet must be shared "Anyone with the link can view".
  POINTS: {
    SHEET_ID: process.env.POINTS_SHEET_ID || "1cLWlSHU_dqtr3F30PiOFUDlyn84oc2pXrE1H4x1XQls",
    PLAYER_GID: process.env.POINTS_PLAYER_GID || "300005",   // PlayerPoints tab
    TEAM_GID: process.env.POINTS_TEAM_GID || "300008",       // TeamTotals tab
    CACHE_SECONDS: 60
  },

  // Apps Script web-app URL (ends in /exec) — writes sales back to the sheet
  APPS_SCRIPT_URL: process.env.APPS_SCRIPT_URL || "https://script.google.com/macros/s/AKfycbz7waPlksM2t3Cc1M_kbtY2EgbJqe3_DSF3KRvhhl_XcXwo2gx3vkIJkRdFDl23luwo/exec",
  SCRIPT_TOKEN: process.env.SCRIPT_TOKEN || "BBL2026_YourOwnRandomSecret_ChangeMe",   // must match TOKEN in the script

  // ── Your friends' franchises ──
  teams: {
    team1:  { name: "Aunty Aaratam Uncle Poooratam", short: "T1",  color: "#3B82F6", password: pass("team1",  "team1") },
    team2:  { name: "Knight Riders",     short: "T2",  color: "#EF4444", password: pass("team2",  "team2") },
    team3:  { name: "11 Mates",          short: "T3",  color: "#F59E0B", password: pass("team3",  "team3") },
    team4:  { name: "Relangi Mavayya",   short: "T4",  color: "#10B981", password: pass("team4",  "team4") },
    team5:  { name: "11 Beasts",         short: "T5",  color: "#8B5CF6", password: pass("team5",  "team5") },
    team6:  { name: "Vattakay Warriors", short: "T6",  color: "#F97316", password: pass("team6",  "team6") },
    team7:  { name: "Sai Ba",            short: "T7",  color: "#EC4899", password: pass("team7",  "team7") }
  },

  // ── The 8 BBL clubs ──
  clubs: {
    ADS: { name: "Adelaide Strikers",   short: "ADS", color: "#00A3E0" },
    BRH: { name: "Brisbane Heat",       short: "BRH", color: "#00B5AD" },
    HBH: { name: "Hobart Hurricanes",   short: "HBH", color: "#8E44C9" },
    MLR: { name: "Melbourne Renegades", short: "MLR", color: "#E4002B" },
    MLS: { name: "Melbourne Stars",     short: "MLS", color: "#00A651" },
    PRS: { name: "Perth Scorchers",     short: "PRS", color: "#F58220" },
    SYS: { name: "Sydney Sixers",       short: "SYS", color: "#E5007E" },
    SYT: { name: "Sydney Thunder",      short: "SYT", color: "#9BCB3B" }
  }
}
