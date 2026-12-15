# 發布到網路上：一步一步

網頁（遊戲畫面）放在 **GitHub Pages**，免費、推送就自動更新。
遊戲伺服器要一直開著處理連線，GitHub Pages 跑不了，所以另外放在 **Render** 的免費方案。

```
玩家瀏覽器 ──開網頁──▶ GitHub Pages（public/ 資料夾）
          └─WebSocket─▶ Render（server.js）
```

以下的帳號名稱以 `wellsfu`、repo 名稱以 `web-battle-game` 為例。

---

## 1. 建立 repo

1. 打開 https://github.com/new
2. Repository name 填 `web-battle-game`。
3. 選 **Public** 或 **Private**：
   - 免費的 GitHub 帳號，Pages 只能從 **Public** repo 發布。
   - 選 Private 也可以先放程式碼，之後要發布時再到 Settings 最下面改成 Public。
4. **不要**勾選「Add a README」等初始檔案，保持空的 repo。按 **Create repository**。

### 推上程式碼

**要讓 Claude 幫你推：** 建好 repo 後跟 Claude 說一聲。如果 Claude 說看不到這個 repo，到 https://github.com/apps/claude/installations/select_target 選你的帳號，在 **Repository access** 選 **All repositories**，或在 **Only select repositories** 加入 `web-battle-game`，按 **Save**。

**自己推：** 在專案資料夾執行

```bash
git init
git add .
git commit -m "即時多人對戰雛形"
git branch -M main
git remote add origin https://github.com/wellsfu/web-battle-game.git
git push -u origin main
```

推上去後，repo 的 **Actions** 分頁會自動跑「測試」，綠色勾勾代表兩人連線同步測試通過。

---

## 2. 開啟 GitHub Pages

1. repo → **Settings** → 左側 **Pages**。
2. **Build and deployment** 的 **Source** 選 **GitHub Actions**。
3. 到 **Actions** 分頁 → 左側「發布網頁到 GitHub Pages」→ **Run workflow**。
   （第一次推送時 Pages 還沒開，這個流程會失敗，開好後再跑一次就好。）
4. 跑完後網址是 `https://wellsfu.github.io/web-battle-game/`

這時網頁打得開，但還連不到伺服器，接著做第 3 步。

---

## 3. 部署遊戲伺服器到 Render

1. 到 https://render.com 用 GitHub 帳號註冊／登入。
2. Dashboard 點 **New → Blueprint**。
3. 在 `web-battle-game` 旁邊按 **Connect**（如果看不到，依畫面指示讓 Render 存取這個 repo）。
4. Render 會讀 repo 裡的 `render.yaml`，要你填 **ALLOWED_ORIGINS**，填：
   ```
   https://wellsfu.github.io
   ```
   （只填到網域，不要加 `/web-battle-game`，也不要加結尾斜線。）
5. 按 **Deploy Blueprint**，等它跑完。
6. 打開服務 `web-battle-game-server` 的頁面，上方會有網址，類似 `https://web-battle-game-server.onrender.com`。
   在瀏覽器打開 `那個網址/healthz`，看到 `ok` 就代表伺服器活著。

免費方案的限制：
- 15 分鐘沒有任何連線就會休眠，下次有人連線時約需 1 分鐘喚醒（網頁會顯示「連線中」，等一下再按「加入」）。
- 每月有 750 小時的免費運行時數。

---

## 4. 讓網頁連到伺服器

1. GitHub repo → **Settings** → **Secrets and variables** → **Actions** → **Variables** 分頁 → **New repository variable**。
2. Name 填 `GAME_SERVER_URL`，Value 填 Render 的網址，例如：
   ```
   https://web-battle-game-server.onrender.com
   ```
3. **Actions** → 「發布網頁到 GitHub Pages」→ **Run workflow**，讓網頁帶著新網址重新發布。

---

## 5. 試玩

開兩個分頁到 `https://wellsfu.github.io/web-battle-game/`，房間都填 `lobby`，按「加入」。也可以把網址傳給朋友一起玩。

臨時想連別的伺服器（例如本機）測試，可以在網址加參數：
`https://wellsfu.github.io/web-battle-game/?server=ws://localhost:3000`

---

## 之後怎麼更新

改程式 → 推到 `main`：
- 網頁會自動重新發布到 GitHub Pages。
- Render 預設也會自動重新部署伺服器。

## 常見問題

- **一直顯示「連不上伺服器」：** 伺服器可能在喚醒，等 1 分鐘再按一次「加入」。還是不行就檢查 Render 的 `ALLOWED_ORIGINS` 是不是 `https://wellsfu.github.io`，以及 GitHub 的 `GAME_SERVER_URL` 有沒有設定、設定後有沒有重跑發布。
- **Render 的 Logs 出現「拒絕來源」：** 代表網頁網址和 `ALLOWED_ORIGINS` 不一致，把 Log 裡顯示的來源加進去（多個用逗號分隔）。
