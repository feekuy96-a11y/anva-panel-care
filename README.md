# ANVA Panel Care (GitHub Pages Frontend)

หน้าเว็บจัดการตารางล้างแผงโซลาร์เซลล์ บริษัท อันวาแอนด์โค จำกัด — โฮสต์ชุดหน้าเว็บบน **GitHub Pages** และเรียกใช้ข้อมูล/รูปภาพทั้งหมดผ่าน **Google Apps Script API** (ฐานข้อมูล Google Sheets + รูปภาพใน Google Drive)

## การตั้งค่าก่อนใช้งานจริง
1. Deploy โค้ดหลังบ้านในโฟลเดอร์ `02-Apps-Script` เป็น **Web App** (`Execute as: Me`, `Who has access: Anyone`)
2. แก้ไฟล์ `config.js` ใส่ `API_URL` เป็น Web App URL ของ Apps Script ที่ลงท้ายด้วย `/exec`
3. ตั้งค่า `ANVA_FRONTEND_URL` และ `ANVA_ALLOWED_ORIGINS` ใน **Apps Script > Project Settings > Script Properties** ให้ตรงกับ URL ของ GitHub Pages
4. Push โค้ดโฟลเดอร์นี้ขึ้น GitHub branch `main` และเปิด **Settings > Pages > Source: GitHub Actions**

> **หมายเหตุความปลอดภัย:** Repository นี้ไม่มีข้อมูลลูกค้าและไม่มีรหัสลับใดๆ ความลับทั้งหมดเก็บใน Google Apps Script Script Properties เท่านั้น
