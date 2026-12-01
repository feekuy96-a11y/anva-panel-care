/**
 * ANVA Panel Care — GitHub Pages Frontend Config
 * เชื่อมต่อไปยัง Google Apps Script Web App API (ลงท้ายด้วย /exec)
 * คำเตือน: ห้ามใส่ ANVA_LINK_KEY หรือค่าความลับใดๆ ไว้ในไฟล์นี้เด็ดขาด
 */
window.ANVA_CONFIG = Object.assign({
  API_URL: 'https://script.google.com/macros/s/AKfycbzVCGz9k7t-Mf0LwaN6iZSnS6lBAgmorKxZGww83iPsoNcACA1jONtxS1bLnQsVywn8Uw/exec',
  ACTOR_LABEL: 'web-team'
}, window.ANVA_CONFIG || {});
