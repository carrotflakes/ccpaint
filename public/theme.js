// 最初の表示から正しい配色にする。main.ts を待つと、一瞬だけ違う配色が見える
try {
  if (JSON.parse(localStorage.getItem('ccpaint.settings')).theme === 'light') document.documentElement.classList.add('light');
} catch {
  // 設定がまだないか、壊れている
}
