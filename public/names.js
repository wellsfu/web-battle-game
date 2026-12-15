// 隨機名字：形容詞 + 動物 + 兩位數字，例如「閃電獵鷹27」。伺服器和瀏覽器共用。
(function (root) {
  const ADJ = ['閃電', '鋼鐵', '暴風', '烈焰', '冰霜', '疾風', '暗影', '雷霆', '星光', '狂暴', '沉默', '黃金', '赤紅', '幽靈', '無敵', '飛天'];
  const ANIMAL = ['老虎', '獵鷹', '野狼', '鯊魚', '獅子', '熊貓', '飛龍', '狐狸', '犀牛', '刺蝟', '黑豹', '海豚', '企鵝', '螳螂', '章魚', '水獺'];
  const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length)];
  function randomName(rnd = Math.random) {
    return pick(ADJ, rnd) + pick(ANIMAL, rnd) + String(Math.floor(rnd() * 90) + 10);
  }
  const api = { randomName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Names = api;
})(this);
