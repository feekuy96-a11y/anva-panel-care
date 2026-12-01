/**
 * ANVA Panel Care — GitHub Pages Frontend Config
 * ใส่เฉพาะ Web App URL ของ Google Apps Script (ลงท้ายด้วย /exec)
 * คำเตือน: ห้ามใส่ ANVA_LINK_KEY หรือค่าความลับใดๆ ไว้ในไฟล์นี้เด็ดขาด
 */
window.ANVA_CONFIG = Object.assign({
  API_URL: 'https://script.google.com/macros/s/REPLACE_WITH_YOUR_DEPLOYMENT_ID/exec',
  ACTOR_LABEL: 'web-team'
}, window.ANVA_CONFIG || {});
