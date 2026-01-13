const { ipcRenderer } = require("electron");

// DOM 元素
const accountLabel = document.getElementById("account");
const groupTbody = document.querySelector("#groupTable tbody");
const allRecordTbody = document.getElementById("all-record-tbody");
const singleRecordTbody = document.getElementById("single-record-tbody");
const singleTableContainer = document.getElementById("single-table-container");
const groupCountLabel = document.getElementById("group-count");
const currentGroupLabel = document.getElementById("current-group-name");
const logWindow = document.getElementById("log-window");
const logContent = document.getElementById("log-content");
const btnStart = document.getElementById("btn-start");

// 数据存储
let allRecords = [];           // 汇总数据 (最新在前)
let recordsByGroup = {};       // 按群分类数据 (最早在前，方便排序号)
let currentSelectedGroup = null; // 当前选中的群

// ===== 按钮功能 =====
btnStart.addEventListener("click", () => {
    ipcRenderer.send("start-scan");
    addLog("正在启动引擎...");
    btnStart.textContent = "🚀 启动中...";
    btnStart.disabled = true;
});

document.getElementById("btn-refresh").addEventListener("click", () => {
    ipcRenderer.send("refresh-groups");
    addLog("正在刷新群组...");
});
document.getElementById("btn-open-logs").addEventListener("click", () => ipcRenderer.send("open-logs"));
document.getElementById("btn-toggle-log").addEventListener("click", () => {
    logWindow.style.display = (logWindow.style.display === "flex") ? "none" : "flex";
});

document.getElementById("btn-clear").addEventListener("click", () => {
    if(confirm("确定清空所有记录吗？")) {
        ipcRenderer.send("clear-logs");
        allRecords = [];
        recordsByGroup = {};
        renderAllRecords();
        renderSingleGroupRecords();
        addLog("记录已清空");
    }
});

// ===== 1. 渲染所有群汇总 (最新在最上面) =====
function renderAllRecords() {
    allRecordTbody.innerHTML = "";
    // 显示最新的 50 条
    const list = allRecords.slice(0, 50); 
    
    list.forEach(rec => {
        const row = document.createElement("tr");
        row.innerHTML = `
            <td style="color:#6b7280;">${rec.time}</td>
            <td style="color:#2563eb; font-weight:500">${rec.group}</td>
            <td class="highlight-phone">${rec.phone}</td>
            <td>${rec.detail}</td>
        `;
        allRecordTbody.appendChild(row);
    });
}

// ===== 2. 渲染单群详情 (最早在上面，序号1,2,3...) =====
function renderSingleGroupRecords() {
    singleRecordTbody.innerHTML = "";
    
    if (!currentSelectedGroup) {
        singleRecordTbody.innerHTML = `<tr><td colspan="5" style="color:#999; padding:20px;">请点击上方群组列表选择一个群</td></tr>`;
        currentGroupLabel.textContent = "未选择";
        return;
    }

    currentGroupLabel.textContent = currentSelectedGroup;
    
    // 获取该群数据 (数据结构是: [最早, 第二早, ..., 最新])
    const list = recordsByGroup[currentSelectedGroup] || [];
    
    if (list.length === 0) {
        singleRecordTbody.innerHTML = `<tr><td colspan="5" style="color:#999; padding:20px;">该群暂无新申请</td></tr>`;
        return;
    }
    
    list.forEach((rec, index) => {
        const row = document.createElement("tr");
        
        // ★ 序号计算：从1开始递增 ★
        // 因为list[0]是最早的，所以它的序号是 1
        const serialNum = index + 1;

        row.innerHTML = `
            <td class="col-idx">${serialNum}</td>
            <td style="color:#6b7280;">${rec.time}</td>
            <td style="color:#2563eb; font-weight:500">${rec.group}</td>
            <td class="highlight-phone">${rec.phone}</td>
            <td>${rec.detail}</td>
        `;
        singleRecordTbody.appendChild(row);
    });
    
    // 渲染完后，自动滚动到底部，方便看最新的序号
    setTimeout(() => {
        singleTableContainer.scrollTop = singleTableContainer.scrollHeight;
    }, 50);
}

// ===== IPC 消息接收 =====

ipcRenderer.on("log", (_, msg) => addLog(msg));

ipcRenderer.on("login-success", (_, account) => {
    accountLabel.textContent = account;
    btnStart.textContent = "✅ 运行中";
    btnStart.style.background = "#059669";
});

// 更新群组列表
ipcRenderer.on("update-group-list", (_, groups) => {
    groupTbody.innerHTML = "";
    groupCountLabel.textContent = groups.length;
    
    groups.forEach(g => {
        const tr = document.createElement("tr");
        if (currentSelectedGroup === g.name) tr.classList.add("selected");
        
        tr.innerHTML = `
            <td style="font-weight:500">${g.name}</td>
            <td>${g.members}</td>
            <td>${g.admin}</td>
        `;
        
        // 点击选择群组
        tr.addEventListener("click", () => {
            document.querySelectorAll("#groupTable tr").forEach(r => r.classList.remove("selected"));
            tr.classList.add("selected");
            currentSelectedGroup = g.name;
            renderSingleGroupRecords(); // 刷新底部单群表
        });
        
        groupTbody.appendChild(tr);
    });
});

// 收到新申请记录
ipcRenderer.on("new-record", (_, data) => {
    const now = new Date().toLocaleTimeString("zh-CN", {hour12:false});
    const record = {
        time: now,
        group: data.group,
        phone: data.phone,
        detail: data.detail.replace(/~/g, "").trim()
    };
    
    // 1. 存入总表 (使用 unshift, 最新在最前)
    allRecords.unshift(record);
    renderAllRecords();
    
    // 2. 存入分群表 (使用 push, 保持最早在最前)
    if (!recordsByGroup[data.group]) recordsByGroup[data.group] = [];
    recordsByGroup[data.group].push(record);
    
    // 3. 如果当前正看着这个群，立即刷新底部表格
    if (currentSelectedGroup === data.group) {
        renderSingleGroupRecords();
    }
});

function addLog(msg) {
    const div = document.createElement("div");
    div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    logContent.appendChild(div);
    logContent.scrollTop = logContent.scrollHeight;
}