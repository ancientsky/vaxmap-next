// 嵌入模式的早期標記：在 <head> 同步執行，於第一次繪製前替 <html> 加上 is-embed，
// 讓 CSS 直接隱藏頁首與公告、顯示底部列，避免「先出現再消失」的版面位移（CLS）。
// 判斷規則必須與 embed.js 的 parseEmbed() 相同（hash 或 query 的 embed=1，只認 '1'；tests/embed.test.mjs 會比對）。
// 這裡只加 class，不做其他事；真正的嵌入行為（語言、手勢、postMessage）由 app.js 依 parseEmbed() 啟用。
(function () {
  try {
    var has = function (s) {
      return new URLSearchParams(String(s || '').replace(/^[?#]/, '')).getAll('embed').indexOf('1') !== -1;
    };
    if (has(location.hash) || has(location.search)) document.documentElement.classList.add('is-embed');
  } catch (e) { /* 舊瀏覽器沒有 URLSearchParams：維持完整版面 */ }
})();
