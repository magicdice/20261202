// 載入 Node.js 路徑工具，供靜態檔案目錄使用。
const path = require('node:path'); // 匯入路徑處理工具。
// 載入 Express，以提供 public 目錄中的網頁。
const express = require('express'); // 匯入 Express。
// 載入 HTTP 伺服器與 Socket.IO，提供多人即時連線。
const { createServer } = require('node:http'); // 匯入 HTTP 伺服器建立函式。
const { Server } = require('socket.io'); // 匯入 Socket.IO 伺服器。
// 載入 Node.js 內建的密碼學函式，安全比較老師密碼。
const { timingSafeEqual } = require('node:crypto'); // 匯入固定時間字串比較函式。
// 取得連線設定，並使用要求的預設埠號。
const PORT = Number(process.env.PORT) || 3000; // 讀取埠號環境變數。
const TEACHER_KEY = process.env.TEACHER_KEY || ''; // 讀取老師重設密碼。
const ALLOWED_ORIGINS = (process.env.ALLOW_ORIGIN || '') // 讀取允許跨網域的來源。
  .split(',') // 支援以逗號設定多個來源。
  .map(origin => origin.trim()) // 移除來源網址周圍的空白。
  .filter(Boolean); // 移除空白來源。
// 準備 Express 與 HTTP 伺服器。
const app = express(); // 建立 Express 應用程式。
const httpServer = createServer(app); // 建立承載 Express 的 HTTP 伺服器。
// 判斷來源是否同源，或符合 ALLOW_ORIGIN 的明確設定。
function isAllowedOrigin(origin) { // 定義來源驗證函式。
  return !origin || ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin); // 同源請求可用，跨網域須列入允許清單。
} // 結束來源驗證函式。
// 讓一般 HTTP 請求遵守與 Socket.IO 相同的跨網域規則。
app.use((req, res, next) => { // 註冊簡易 CORS 中介層。
  const origin = req.headers.origin; // 讀取瀏覽器傳入的來源。
  if (origin && isAllowedOrigin(origin)) { // 只為允許的來源加入 CORS 標頭。
    res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.includes('*') ? '*' : origin); // 回應允許的來源。
    res.setHeader('Vary', 'Origin'); // 避免快取混用不同來源的回應。
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS'); // 限定可使用的 HTTP 方法。
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); // 允許 JSON 請求標頭。
  } // 結束允許來源的標頭設定。
  if (req.method === 'OPTIONS') return res.sendStatus(origin && !isAllowedOrigin(origin) ? 403 : 204); // 回應跨網域預檢請求。
  next(); // 繼續處理其他 HTTP 請求。
}); // 結束 CORS 中介層。
// 提供 public 目錄內的 HTML、CSS、JavaScript 等靜態檔案。
app.use(express.static(path.join(__dirname, 'public'))); // 對外提供 public 網頁。
app.get('/game', (req, res) => res.sendFile(path.join(__dirname, 'index.html'))); // 由多人伺服器同源提供 3D 遊戲頁面。
// 對沒有對應網頁的路徑回傳明確的 404。
app.use((req, res) => res.status(404).send('找不到網頁')); // 回應不存在的路徑。
// 建立 Socket.IO，僅接受同源或 ALLOW_ORIGIN 列出的瀏覽器來源。
const io = new Server(httpServer, { // 建立即時通訊伺服器。
  cors: { origin: (origin, callback) => callback(null, isAllowedOrigin(origin)) }, // 驗證跨網域來源。
}); // 結束 Socket.IO 設定。
// 玩家資料只存於此 Map，直到離線或老師重設遊戲。
const players = new Map(); // 以 Socket.IO 連線識別碼保存玩家。
const PLAYER_ROOM = 'players'; // 定義已加入玩家使用的聊天室房間。
const CHAT_HISTORY_LIMIT = 50; // 限制記憶體中保留的最近聊天訊息數。
const CHAT_MESSAGE_MAX_LENGTH = 200; // 限制單則聊天訊息長度。
const CHAT_RATE_LIMIT_MS = 1000; // 設定單一玩家每則訊息至少間隔一秒。
const chatHistory = []; // 僅在記憶體保存最近聊天訊息。
let completionOrder = 0; // 記錄本局完成答題的先後順序。
let roundStartedAt = Date.now(); // 以伺服器時間記錄本局開始時間。
// 確認傳入值是一般物件，而不是陣列或空值。
function isRecord(value) { // 定義物件檢查函式。
  return value !== null && typeof value === 'object' && !Array.isArray(value); // 只接受一般物件。
} // 結束物件檢查函式。
// 驗證數值是否為有限數，並介於指定範圍內。
function isInRange(value, min, max) { // 定義數值範圍檢查函式。
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max; // 排除字串、NaN、無限值與越界數值。
} // 結束數值範圍檢查函式。
function isOnGameMap(x, z) { // 判斷座標是否位於五座島嶼或連接橋面上。
  const centers = [[0, 0, 8.65], [0, -21, 7.65], [21, 0, 7.65], [0, 21, 7.65], [-21, 0, 7.65]]; // 記錄各島中心與實際可行走半徑。
  if (centers.some(([cx, cz, halfSize]) => Math.abs(x - cx) <= halfSize && Math.abs(z - cz) <= halfSize)) return true; // 判斷是否位於島嶼可行走區。
  const bridgeStart = 7.35, bridgeEnd = 14.05, bridgeHalfWidth = 1.3; // 記錄橋面的座標範圍。
  const horizontalBridge = Math.abs(z) <= bridgeHalfWidth && ((x >= bridgeStart && x <= bridgeEnd) || (x <= -bridgeStart && x >= -bridgeEnd)); // 判斷東西向橋面。
  const verticalBridge = Math.abs(x) <= bridgeHalfWidth && ((z >= bridgeStart && z <= bridgeEnd) || (z <= -bridgeStart && z >= -bridgeEnd)); // 判斷南北向橋面。
  return horizontalBridge || verticalBridge; // 島嶼與橋面以外均視為不在地圖上。
} // 結束遊戲地圖範圍判斷。
// 將格式錯誤的事件回覆給該玩家，不影響其他連線。
function reject(socket, message) { // 定義事件拒絕回覆函式。
  socket.emit('error', { message }); // 傳送可讀取的錯誤訊息。
} // 結束事件拒絕回覆函式。
// 整理目前排行榜，並以完成順序或即時答題進度排序。
function getRank() { // 定義排行榜產生函式。
  return [...players.values()] // 複製目前玩家資料供排序。
    .filter(player => player.connected && player.onMap) // 僅保留在線且位於島嶼或橋面上的玩家。
    .sort((a, b) => { // 先依完成順序排列已完成者，再依即時答題進度排列其他玩家。
      if (a.finishOrder !== null || b.finishOrder !== null) { // 先比較是否已完成六題。
        if (a.finishOrder === null) return 1; // 未完成者排在已完成者之後。
        if (b.finishOrder === null) return -1; // 已完成者排在未完成者之前。
        return a.finishOrder - b.finishOrder; // 已完成者依伺服器記錄的完成順序排列。
      } // 結束已完成玩家排序。
      return b.correct - a.correct || b.firstCorrect - a.firstCorrect || a.joinedAt - b.joinedAt; // 其餘玩家依答對數、首答數與加入時間排序。
    }) // 結束排行榜排序。
    .map((player, index) => ({ // 轉成對外公開的排行榜欄位。
      rank: index + 1, // 加上名次。
      id: player.id, // 提供連線識別碼。
      nickname: player.nickname, // 提供玩家暱稱。
      characterId: player.characterId, // 提供角色編號。
      color: player.color, // 提供玩家選擇的顏色。
      correct: player.correct, // 提供答對題數。
      firstCorrect: player.firstCorrect, // 提供首次作答答對題數。
      finishOrder: player.finishOrder, // 提供完成順序，未完成為 null。
      durationMs: player.durationMs, // 提供伺服器計算的用時，未完成為 null。
      connected: player.connected, // 顯示玩家是否仍在線。
    })); // 結束排行榜轉換。
} // 結束排行榜產生函式。
// 有排行榜資料變動時，一律廣播目前完整排行榜。
function broadcastRank() { // 定義排行榜廣播函式。
  io.emit('rank', getRank()); // 傳送排行榜給所有連線。
} // 結束排行榜廣播函式。
function reindexFinishOrder() { // 只依目前仍在地圖上的完成者重排完成順序。
  const completed = [...players.values()] // 複製目前玩家資料供排序。
    .filter(player => player.connected && player.onMap && player.finishedAt !== null) // 只保留仍在地圖上且已完成的玩家。
    .sort((a, b) => a.finishedAt - b.finishedAt || a.finishOrder - b.finishOrder); // 依伺服器完成時間與原順序排列。
  completed.forEach((player, index) => { player.finishOrder = index + 1; }); // 重新編列連續的完成順序。
  completionOrder = completed.length; // 更新目前有效的完成者數量。
} // 結束完成順序重排。
// 排行榜與位置同步共用玩家資料，但位置只包括在線玩家。
function getPositions() { // 定義位置資料產生函式。
  return [...players.values()] // 讀取目前玩家資料。
    .filter(player => player.connected && player.onMap) // 排除離線及不在地圖上的玩家。
    .map(player => ({ id: player.id, nickname: player.nickname, characterId: player.characterId, color: player.color, x: player.x, z: player.z, facing: player.facing })); // 傳送位置、顏色與姓名標示所需欄位。
} // 結束位置資料產生函式。
// 設定允許的角色編號範圍為 0 至 5。
const MIN_CHARACTER_ID = 0; // 最小角色編號。
const MAX_CHARACTER_ID = 5; // 最大角色編號。
const SPAWN_POINTS = [ // 預先安排中央島上的不同出生位置，避免玩家與姓名標示重疊。
  { x: -3.5, z: -1.5 }, // 中央島西側位置。
  { x: 3.5, z: -1.5 }, // 中央島東側位置。
  { x: -7, z: -1.5 }, // 中央島西緣位置。
  { x: 7, z: -1.5 }, // 中央島東緣位置。
  { x: -7, z: 1.5 }, // 中央島西北側位置。
  { x: 7, z: 1.5 }, // 中央島東北側位置。
  { x: -7, z: 4.4 }, // 中央島西北端位置。
  { x: 7, z: 4.4 }, // 中央島東北端位置。
]; // 結束中央島出生位置清單。
// 設定角色可移動的座標與面向範圍。
const MIN_POSITION = -100; // 最小 x、z 座標。
const MAX_POSITION = 100; // 最大 x、z 座標。
const MIN_FACING = -Math.PI * 2; // 最小面向角度。
const MAX_FACING = Math.PI * 2; // 最大面向角度。
// 處理玩家連線與遊戲事件。
io.on('connection', socket => { // 註冊新玩家連線處理函式。
  let lastChatMessageAt = 0; // 記錄此連線上次成功傳送聊天訊息的伺服器時間。
  socket.emit('rank', getRank()); // 讓尚未設定暱稱的連線也能查看島上即時排行榜。
  socket.emit('positions', getPositions()); // 同步目前島上玩家，但不將此連線列入名單。
  socket.on('join', data => { // 接收加入遊戲事件。
    if (!isRecord(data) || typeof data.nickname !== 'string' || typeof data.characterId !== 'number' || typeof data.color !== 'string') return reject(socket, '加入資料格式錯誤'); // 驗證暱稱、角色與顏色的基本型別。
    const nickname = data.nickname.trim(); // 移除暱稱前後空白。
    if (!nickname || [...nickname].length > 12 || /[\u0000-\u001f\u007f]/u.test(nickname)) return reject(socket, '暱稱需為 1 至 12 個字，且不可包含控制字元'); // 限制暱稱長度並拒絕控制字元。
    if (!Number.isInteger(data.characterId) || !isInRange(data.characterId, MIN_CHARACTER_ID, MAX_CHARACTER_ID)) return reject(socket, '角色編號必須是 0 至 5 的整數'); // 驗證角色編號。
    if (!/^#[0-9a-f]{6}$/i.test(data.color)) return reject(socket, '顏色必須是 #RRGGBB 格式'); // 限定為六位十六進位色碼。
    if (players.has(socket.id)) return reject(socket, '此連線已加入遊戲'); // 避免重複加入重置計時。
    const activeCount = [...players.values()].filter(player => player.connected).length; // 依目前在線人數選擇出生位置。
    const spawn = SPAWN_POINTS[activeCount % SPAWN_POINTS.length]; // 取得中央島上尚未使用的位置。
    const joinedAt = Date.now(); // 以伺服器時間記下加入時間。
    players.set(socket.id, { // 建立該玩家本局資料。
      id: socket.id, // 記錄伺服器產生的連線識別碼。
      nickname, // 記錄通過驗證的暱稱。
      characterId: data.characterId, // 記錄通過驗證的角色編號。
      color: data.color.toUpperCase(), // 保存標準化的玩家顏色。
      x: spawn.x, // 設定伺服器分配的初始 x 座標。
      z: spawn.z, // 設定伺服器分配的初始 z 座標。
      facing: 0, // 設定初始面向角度。
      correct: 0, // 設定初始答對題數。
      firstCorrect: 0, // 設定初始首答答對題數。
      joinedAt, // 保存伺服器加入時間。
      connected: true, // 標記玩家在線。
      onMap: true, // 加入時出生於中央島。
      finishOrder: null, // 尚未完成答題。
      durationMs: null, // 尚無完成用時。
      finishedAt: null, // 尚無伺服器完成時間。
    }); // 結束玩家資料建立。
    socket.join(PLAYER_ROOM); // 將已加入遊戲的玩家加入聊天房間。
    socket.emit('joined', { id: socket.id, roundStartedAt, x: spawn.x, z: spawn.z }); // 回覆加入成功、開始時間與出生位置。
    socket.emit('chat:history', chatHistory); // 傳送目前保留的最近聊天訊息。
    broadcastRank(); // 新玩家加入後更新排行榜。
    io.emit('positions', getPositions()); // 立即同步目前在線玩家的位置。
  }); // 結束 join 事件處理。
  socket.on('chat:send', data => { // 接收玩家傳送聊天訊息事件。
    const player = players.get(socket.id); // 讀取已加入的玩家資料。
    if (!player || !player.connected) return socket.emit('chat:error', { message: '請先加入遊戲再聊天。' }); // 未加入遊戲的連線不可傳送訊息。
    if (!isRecord(data) || typeof data.message !== 'string') return socket.emit('chat:error', { message: '訊息格式錯誤。' }); // 驗證訊息資料格式。
    const messageText = data.message.trim(); // 移除訊息前後空白。
    if (!messageText || [...messageText].length > CHAT_MESSAGE_MAX_LENGTH || /[\u0000-\u001f\u007f]/u.test(messageText)) return socket.emit('chat:error', { message: '訊息不可為空白、不可含控制字元，且最多 200 字。' }); // 限制訊息內容、控制字元與長度。
    const sentAt = Date.now(); // 以伺服器時間記錄訊息時間。
    if (sentAt - lastChatMessageAt < CHAT_RATE_LIMIT_MS) return socket.emit('chat:error', { message: '請稍候再傳送下一則訊息。' }); // 限制訊息頻率，避免洗版。
    lastChatMessageAt = sentAt; // 更新成功傳送時間。
    const chatMessage = { id: socket.id, nickname: player.nickname, color: player.color, message: messageText, sentAt }; // 僅使用伺服器驗證過的身分資料建立訊息。
    chatHistory.push(chatMessage); // 將新訊息加入最近聊天記錄。
    if (chatHistory.length > CHAT_HISTORY_LIMIT) chatHistory.shift(); // 超過保存上限時移除最舊訊息。
    io.to(PLAYER_ROOM).emit('chat:message', chatMessage); // 廣播給所有已加入遊戲的玩家。
  }); // 結束聊天訊息處理。
  socket.on('move', data => { // 接收玩家移動事件。
    const player = players.get(socket.id); // 讀取已加入的玩家。
    if (!player) return reject(socket, '請先加入遊戲'); // 未加入的連線不可移動。
    if (!isRecord(data) || !isInRange(data.x, MIN_POSITION, MAX_POSITION) || !isInRange(data.z, MIN_POSITION, MAX_POSITION) || !isInRange(data.facing, MIN_FACING, MAX_FACING)) return reject(socket, '位置或面向超出允許範圍'); // 驗證座標與面向。
    player.x = data.x; // 更新玩家 x 座標。
    player.z = data.z; // 更新玩家 z 座標。
    player.facing = data.facing; // 更新玩家面向角度。
    const wasOnMap = player.onMap; // 保存移動前是否位於遊戲地圖。
    player.onMap = isOnGameMap(player.x, player.z); // 依伺服器地圖範圍更新玩家所在狀態。
    if (wasOnMap && !player.onMap) { // 玩家離開島嶼與橋面時清除本局排名資料。
      player.correct = 0; // 清除答對題數。
      player.firstCorrect = 0; // 清除首次答對題數。
      player.finishOrder = null; // 清除完成順序。
      player.durationMs = null; // 清除完成用時。
      player.finishedAt = null; // 清除完成時間紀錄。
      reindexFinishOrder(); // 移除離島玩家對其他人的完成順序影響。
      broadcastRank(); // 玩家離開地圖後立即更新排行榜。
    } // 結束離開地圖處理。
    if (!wasOnMap && player.onMap) { // 玩家重新回到島嶼時重新開始計分。
      player.joinedAt = Date.now(); // 以伺服器時間重新記錄本次開始時間。
      broadcastRank(); // 玩家回到地圖後立即加入排行榜。
    } // 結束返回地圖處理。
  }); // 結束 move 事件處理。
  socket.on('progress', data => { // 接收答題進度事件。
    const player = players.get(socket.id); // 讀取已加入的玩家。
    if (!player) return reject(socket, '請先加入遊戲'); // 未加入的連線不可送出進度。
    if (!player.onMap) return reject(socket, '請回到島嶼或橋面後再記錄答題進度'); // 不在地圖上的玩家不記錄成績。
    if (!isRecord(data) || !Number.isInteger(data.correct) || !Number.isInteger(data.firstCorrect) || !isInRange(data.correct, 0, 6) || !isInRange(data.firstCorrect, 0, 6) || data.firstCorrect > data.correct) return reject(socket, '答題進度必須介於 0 至 6，且首次答對不可多於答對題數'); // 驗證進度欄位與數值範圍。
    if (data.correct < player.correct || data.firstCorrect < player.firstCorrect) return reject(socket, '答題進度不可倒退'); // 防止進度倒退。
    if (player.finishOrder !== null && (data.correct !== player.correct || data.firstCorrect !== player.firstCorrect)) return reject(socket, '完成答題後不可再修改進度'); // 鎖定完成後的成績與排名。
    const changed = data.correct !== player.correct || data.firstCorrect !== player.firstCorrect; // 判斷排行榜資料是否變更。
    player.correct = data.correct; // 更新答對題數。
    player.firstCorrect = data.firstCorrect; // 更新首次作答答對題數。
    if (player.correct === 6 && player.finishOrder === null) { // 首次六題全對時記錄完成資訊。
      const finishedAt = Date.now(); // 以伺服器時間記下完成時間。
      player.finishOrder = ++completionOrder; // 以伺服器收到事件的順序決定名次。
      player.durationMs = Math.max(0, finishedAt - player.joinedAt); // 以伺服器加入時間計算用時。
      player.finishedAt = finishedAt; // 保存伺服器完成時間供有效玩家重新排序。
    } // 結束完成資訊紀錄。
    if (changed) broadcastRank(); // 排行榜資料改變時才廣播。
  }); // 結束 progress 事件處理。
  socket.on('reset', data => { // 接收老師重設本局事件。
    if (!isRecord(data) || typeof data.password !== 'string' || !TEACHER_KEY) return reject(socket, '未設定老師密碼或重設資料格式錯誤'); // 未設定密碼時一律拒絕重設。
    const supplied = Buffer.from(data.password); // 將收到的密碼轉成位元組。
    const expected = Buffer.from(TEACHER_KEY); // 將環境變數密碼轉成位元組。
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reject(socket, '老師密碼錯誤'); // 以固定時間方式比較同長度密碼。
    players.clear(); // 清空本局所有玩家與排行榜。
    chatHistory.length = 0; // 清空本局聊天記錄。
    completionOrder = 0; // 重設完成順序。
    roundStartedAt = Date.now(); // 以伺服器時間開始新一局。
    for (const connectedSocket of io.sockets.sockets.values()) connectedSocket.emit('reset', { roundStartedAt }); // 通知所有用戶重新加入新的一局。
    io.to(PLAYER_ROOM).emit('chat:history', []); // 通知已加入玩家清空聊天訊息。
    io.emit('positions', []); // 清空所有玩家位置。
    broadcastRank(); // 廣播清空後的排行榜。
  }); // 結束 reset 事件處理。
  socket.on('disconnect', () => { // 接收玩家離線事件。
    const player = players.get(socket.id); // 讀取離線玩家資料。
    if (!player) return; // 忽略尚未加入的連線。
    players.delete(socket.id); // 離線玩家不保留排名或完成紀錄。
    reindexFinishOrder(); // 移除離線玩家後重新排列仍有效的完成順序。
    io.emit('positions', getPositions()); // 移除該玩家的即時位置。
    broadcastRank(); // 更新排行榜上的在線狀態。
  }); // 結束 disconnect 事件處理。
}); // 結束連線事件處理。
// 每 0.1 秒廣播所有在線玩家的位置與面向。
setInterval(() => io.emit('positions', getPositions()), 100); // 依要求每秒同步十次。
// 啟動 HTTP 與 Socket.IO 伺服器。
httpServer.listen(PORT, '0.0.0.0', () => { // 在所有網路介面監聽設定埠號。
  console.log(`多人遊戲伺服器已啟動：http://localhost:${PORT}`); // 顯示本機連線網址。
  if (!TEACHER_KEY) console.warn('尚未設定 TEACHER_KEY，老師重設功能目前停用。'); // 明確提醒未設定老師密碼。
  if (ALLOWED_ORIGINS.length) console.log(`允許跨網域來源：${ALLOWED_ORIGINS.join(', ')}`); // 顯示已設定的跨網域來源。
}); // 結束伺服器啟動流程。
