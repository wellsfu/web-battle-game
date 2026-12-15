// 遊戲伺服器網址（Render）。在本機（localhost）開網頁時會改連本機伺服器。
// 若 repo 設定了 GAME_SERVER_URL 變數，發布流程會用它覆寫這個檔案。
// 也可以在網址後面加 ?server=wss://你的伺服器 臨時指定。
window.GAME_CONFIG = { serverUrl: 'https://web-battle-game-server.onrender.com' };
