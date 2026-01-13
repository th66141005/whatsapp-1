import { app, BrowserWindow, ipcMain, shell } from "electron";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { execSync } from "child_process";
import pkg from "whatsapp-web.js";
const { Client, LocalAuth } = pkg;

// ===== Mac/Windows 适配 =====
const isMac = process.platform === "darwin";
const USER_AGENT = isMac
  ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

function getChromePath() {
  const platform = process.platform;
  if (platform === "darwin") {
    const macPaths = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary"
    ];
    for (const p of macPaths) if (fs.existsSync(p)) return p;
    return null;
  }
  return null;
}

// ===== 变量定义 =====
const chromePath = getChromePath();
const recordCache = new Set();      // 去重缓存
const startTimestamp = Math.floor(Date.now() / 1000);
const handledRequests = new Set();  // 请求去重

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ❌ 严禁使用 process.cwd()
// ✅ 定义全局变量，在 app.ready 后赋值
let LOGS_DIR = "";
let SESSION_DIR = "";

let win = null;
let waClient = null;
let monitorTimer = null;
let loginHandled = false;

function log(msg) {
  console.log(msg);
  if (win && !win.isDestroyed()) win.webContents.send("log", msg);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 850,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false, // 允许 renderer 直接用 require
      sandbox: false,
      webSecurity: false
    },
    title: "WhatsApp 监控器 (Pro 最终版)"
  });

  win.loadFile(path.join(__dirname, "index.html"));
}

// ===== 核心修复：正确获取 Mac 路径 =====
app.whenReady().then(() => {
  // 获取系统允许的应用数据目录
  // Mac: ~/Library/Application Support/WA Group Scanner/
  const userDataPath = app.getPath("userData");

  // 设置绝对路径
  LOGS_DIR = path.join(userDataPath, "logs");
  SESSION_DIR = path.join(userDataPath, "sessions");

  // 创建目录
  if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
  if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });

  console.log("数据存储路径:", userDataPath); 

  createWindow();
});

app.on("window-all-closed", () => { app.quit(); });

// ===== 业务逻辑 =====
ipcMain.on("start-scan", async () => {
  if (waClient) return;

  const pupConf = {
    headless: false,
    ignoreHTTPSErrors: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      `--user-agent=${USER_AGENT}`
    ],
    defaultViewport: null
  };

  if (chromePath) pupConf.executablePath = chromePath;

  waClient = new Client({
    authStrategy: new LocalAuth({ dataPath: path.join(SESSION_DIR, "main") }),
    puppeteer: pupConf,
    userAgent: USER_AGENT
  });

  waClient.on("qr", () => log("📱 请在弹出窗口扫码登录..."));
  
  waClient.on("ready", () => {
    log("✅ 登录成功！正在同步数据...");
    handleLoginReady();
  });
  
  waClient.on("disconnected", () => {
      log("⚠️ 连接断开");
      if(monitorTimer) clearInterval(monitorTimer);
      loginHandled = false;
  });

  waClient.initialize().catch(e => log("❌ 初始化失败: " + e.message));
});

ipcMain.on("refresh-groups", async () => {
    if(!waClient) return;
    const groups = await loadGroups(waClient);
    if(monitorTimer) clearInterval(monitorTimer);
    startRequestScan(waClient, groups, "当前账号");
});

// 打开日志 (修复后这里会打开正确的 Library 目录)
ipcMain.on("open-logs", () => {
    if(LOGS_DIR) shell.openPath(LOGS_DIR);
});

ipcMain.on("clear-logs", () => {
    try {
        if(!LOGS_DIR) return;
        const files = fs.readdirSync(LOGS_DIR);
        for (const f of files) fs.unlinkSync(path.join(LOGS_DIR, f));
        recordCache.clear();
        log("🧹 日志已清空");
    } catch(e) { log("清空失败: " + e.message); }
});

async function handleLoginReady() {
    if(loginHandled) return;
    loginHandled = true;
    await new Promise(r => setTimeout(r, 2000));
    
    let account = "未知";
    if(waClient.info && waClient.info.wid) {
        account = "+" + waClient.info.wid.user;
    }
    
    if(win) win.webContents.send("login-success", account);
    
    const groups = await loadGroups(waClient);
    startRequestScan(waClient, groups, account);
}

async function loadGroups(client) {
    try {
        const chats = await client.getChats();
        const groups = chats.filter(c => c.isGroup);
        log(`📋 加载到 ${groups.length} 个群组`);
        
        const uiList = groups.map(g => ({
            id: g.id._serialized,
            name: g.name,
            members: g.participants.length,
            admin: "?"
        }));
        
        if(win) win.webContents.send("update-group-list", uiList);
        return groups;
    } catch(e) {
        log("⚠️ 群组加载重试中...");
        return [];
    }
}

function startRequestScan(client, groups, account) {
    log("🔍 开始轮询入群申请 (含智能解析)...");
    
    monitorTimer = setInterval(async () => {
        for(const g of groups) {
            try {
                const chat = await client.getChatById(g.id._serialized);
                const reqs = await chat.getGroupMembershipRequests();
                
                for(const r of reqs) {
                    if(r.t > startTimestamp) {
                        await processRequest(client, chat, r, account);
                    }
                }
            } catch(e) {}
        }
    }, 2500); 
}

async function processRequest(client, groupChat, req, account) {
    const requesterId = req.id._serialized || (req.id.user + '@c.us');
    const reqKey = `${groupChat.id._serialized}_${requesterId}_${req.t}`;
    
    if(handledRequests.has(reqKey)) return;
    handledRequests.add(reqKey);

    let realPhone = "";
    let displayName = "";

    try {
        const contact = await client.getContactById(requesterId);
        displayName = contact.pushname || contact.name || contact.verifiedName || contact.shortName;
        if (contact.number) realPhone = contact.number;
    } catch(e) {}

    if (!displayName && req.data && req.data.notifyName) displayName = req.data.notifyName;
    if (!displayName) displayName = "未知昵称";

    if(!realPhone && req.id.user && req.id.user.length < 16) realPhone = req.id.user;
    const phoneText = realPhone ? `+${realPhone}` : `(LID: ${req.id.user})`;
    
    const cacheKey = `${groupChat.name}_${phoneText}`;
    if (recordCache.has(cacheKey)) return;

    recordCache.add(cacheKey);
    
    const recordLine = `${phoneText} ~ ${displayName}`;
    log(`[新申请] ${groupChat.name} | ${phoneText} | ${displayName}`);
    
    saveToFile(groupChat.name, recordLine, account);
    
    if(win) {
        win.webContents.send("new-record", {
            group: groupChat.name,
            phone: phoneText,
            detail: displayName
        });
    }
}

function saveToFile(groupName, line, account) {
    if(!LOGS_DIR) return;
    const cleanName = groupName.replace(/[\\/:*?"<>|]/g, "_");
    const filePath = path.join(LOGS_DIR, `${cleanName}_记录.txt`);
    
    if(!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, `群名: ${groupName}\n监控号: ${account}\n\n`, "utf8");
    }
    fs.appendFileSync(filePath, line + " 请求加入\n", "utf8");
}