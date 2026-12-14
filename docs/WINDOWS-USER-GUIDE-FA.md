# راهنمای کامل کاربر ویندوز — MovieCatalog (نسخه ۶.۱.۲)

این راهنما برای نصب، راه‌اندازی، استفادهٔ روزمره، پشتیبان‌گیری، ارتقا و عیب‌یابی نسخهٔ ویندوز ۶۴-بیتی **MovieCatalog** (`MovieCatalog-Setup-x64.exe`) نوشته شده است.

> **وضعیت امضای دیجیتال (شفافیت امنیتی):** فایل نصب `MovieCatalog-Setup-x64.exe` در حال حاضر **بدون امضای دیجیتال (Unsigned / بدون گواهی Authenticode)** منتشر می‌شود. پیش از اجرا، حتماً هش **SHA-256** فایل را مطابق بخش ۲ بررسی کنید و **هرگز Windows Defender یا SmartScreen را غیرفعال نکنید.**

---

## فهرست مطالب

1. [پیش‌نیازها و ویژگی‌های نصب‌کننده](#۱-پیشنیازها-و-ویژگیهای-نصبکننده)
2. [بررسی اصالت فایل (SHA-256) و هشدار Windows Defender SmartScreen](#۲-بررسی-اصالت-فایل-sha-256-و-هشدار-windows-defender-smartscreen)
3. [نصب برنامه (گرافیکی و بی‌صدا)](#۳-نصب-برنامه-گرافیکی-و-بیصدا)
4. [اجرای اولیه، دسترسی شبکهٔ محلی (LAN) و فایروال](#۴-اجرای-اولیه-دسترسی-شبکهٔ-محلی-lan-و-فایروال)
5. [استفاده از برنامهٔ سینی سیستم (System Tray)](#۵-استفاده-از-برنامهٔ-سینی-سیستم-system-tray)
6. [ارتقا به نسخهٔ جدیدتر](#۶-ارتقا-به-نسخهٔ-جدیدتر)
7. [پشتیبان‌گیری و بازیابی (مسیرهای دقیق ProgramData)](#۷-پشتیبانگیری-و-بازیابی-مسیرهای-دقیق-programdata)
8. [حذف برنامه و بازیابی پس از حذف](#۸-حذف-برنامه-و-بازیابی-پس-از-حذف)
9. [عیب‌یابی (Troubleshooting)](#۹-عیبیابی-troubleshooting)

---

## ۱. پیش‌نیازها و ویژگی‌های نصب‌کننده

- **سیستم‌عامل:** ویندوز ۱۰ یا ویندوز ۱۱ نسخهٔ **۶۴-بیتی (x64)** (یا Windows Server 64-bit).
- **کاملاً آفلاین:** در زمان نصب هیچ دانلودی از اینترنت انجام نمی‌شود؛ نسخهٔ داخلی Node.js، برنامهٔ سرور، سرویس ویندوز (`MovieCatalogService`) و برنامهٔ سینی سیستم (`MovieCatalog.Tray.exe`) همگی داخل فایل نصب قرار دارند.
- **مسیر پیش‌فرض نصب فایل‌های برنامه:** `"C:\Program Files\MovieCatalog"` (فقط‌خواندنی برای کاربران عادی).
- **مسیر ذخیرهٔ داده‌های شما:** `"%ProgramData%\MovieCatalog"` (معمولاً `"C:\ProgramData\MovieCatalog"`). این پوشه در زمان ارتقا و حتی هنگام حذف برنامه **دست‌نخورده حفظ می‌شود**.

---

## ۲. بررسی اصالت فایل (SHA-256) و هشدار Windows Defender SmartScreen

### گام ۱: بررسی هش SHA-256 پیش از اجرا

هر دو فایل `MovieCatalog-Setup-x64.exe` و `MovieCatalog-Setup-x64.exe.sha256` را از صفحهٔ رسمی **GitHub Releases** همین مخزن دانلود کنید. سپس در **PowerShell** دستور زیر را اجرا کنید (مسیر واقعی فایل دانلودشده را داخل گیومه قرار دهید):

```powershell
Get-FileHash -LiteralPath "C:\Users\<YourUser>\Downloads\MovieCatalog-Setup-x64.exe" -Algorithm SHA256
```

مقدار ستون `Hash` را (بدون حساسیت به حروف کوچک و بزرگ) با مقدار درج‌شده داخل فایل `MovieCatalog-Setup-x64.exe.sha256` و توضیحات صفحهٔ GitHub Release مقایسه کنید.

- **اگر هش دقیقاً یکسان نبود:** فایل را **اجرا نکنید**، آن را حذف کنید و دوباره از صفحهٔ رسمی GitHub Releases دانلود نمایید.
- **اگر هش دقیقاً یکسان بود:** می‌توانید با اطمینان به گام ۲ بروید.

### گام ۲: برخورد ایمن با هشدار SmartScreen

از آنجا که نصب‌کننده فعلاً فاقد گواهی امضای دیجیتال پولی (Authenticode) است، ممکن است ویندوز پنجرهٔ آبی **Windows protected your PC** با پیام **Unknown publisher** نمایش دهد:

1. ابتدا مطمئن شوید گام ۱ (تطابق دقیق `SHA-256`) را انجام داده‌اید.
2. روی گزینهٔ **More info** (اطلاعات بیشتر) کلیک کنید.
3. نام فایل `MovieCatalog-Setup-x64.exe` را دوباره چک کنید و سپس روی **Run anyway** (اجرا به هر حال) کلیک کنید.

> **توصیهٔ مهم امنیتی:** هرگز Windows Defender، ویژگی SmartScreen یا Windows Defender Firewall را به‌صورت سراسری غیرفعال نکنید. بررسی `SHA-256` و استفاده از **More info ← Run anyway** تنها برای فایل تأییدشده، امن‌ترین روش برای نرم‌افزارهای بدون امضای دیجیتال است.

---

## ۳. نصب برنامه (گرافیکی و بی‌صدا)

### روش الف) نصب گرافیکی (پیشنهادی)

1. فایل `MovieCatalog-Setup-x64.exe` را اجرا کنید و در پنجرهٔ UAC دسترسی مدیر (Administrator) را تأیید کنید.
2. مسیر پیش‌فرض `"C:\Program Files\MovieCatalog"` را تأیید کنید و مراحل نصب را ادامه دهید.
3. نصب‌کننده به‌صورت خودکار موارد زیر را انجام می‌دهد:
   - نصب فایل‌های برنامه در `"C:\Program Files\MovieCatalog"`.
   - ایجاد و ایمن‌سازی مجوزهای پوشهٔ داده در `"%ProgramData%\MovieCatalog"`.
   - ثبت سرویس ویندوز `MovieCatalogService` با حساب کم‌امتیاز `NT AUTHORITY\LocalService` و شروع خودکار با ویندوز (`Automatic`).
   - ساخت یک قانون فایروال اختصاصی با نام `MovieCatalog-Private-LAN` **فقط روی شبکهٔ خصوصی (Private)**.
   - اجرای سرویس و صبر برای آماده شدن سرور HTTP و ارتباط Named Pipe.
   - ثبت اجرای خودکار سینی سیستم (`MovieCatalogTray`) در `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` برای کاربر واردشده.
4. در صفحهٔ پایانی، با تیک گزینهٔ **Launch MovieCatalog System Tray now** برنامهٔ سینی سیستم اجرا می‌شود.

> **نکتهٔ مهم دربارهٔ حساب مدیر جداگانه (UAC):** اگر با یک حساب کاربری عادی (Standard User) وارد ویندوز شده‌اید و نصب‌کننده را با **Run as administrator** تحت یک حساب مدیر دیگر اجرا کرده‌اید، اجرای خودکار سینی سیستم برای آن حساب مدیر ثبت می‌شود. برای فعال کردن اجرای خودکار Tray برای کاربر عادی، یک‌بار در همان حساب کاربری عادی دستور زیر را در PowerShell اجرا کنید:
> ```powershell
> powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\tray\install-tray-startup.ps1"
> ```

### روش ب) نصب بی‌صدا (برای خودکارسازی / ادمین)

در PowerShell یا Command Prompt با دسترسی مدیر:

```powershell
& "C:\Path\To\MovieCatalog-Setup-x64.exe" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
```

---

## ۴. اجرای اولیه، دسترسی شبکهٔ محلی (LAN) و فایروال

### ۱. ساخت حساب مدیر در اولین اجرا

1. روی آیکون **MovieCatalog** در سینی سیستم (کنار ساعت ویندوز) کلیک‌راست کنید و **Open MovieCatalog** را بزنید (یا در مرورگر همان رایانه آدرس `http://localhost:3000/` را باز کنید).
2. در اولین اجرا، پنجرهٔ **«راه‌اندازی اولیه»** نمایش داده می‌شود. ساخت حساب مدیر به دلایل امنیتی **فقط از خود رایانهٔ سرور (`localhost`)** مجاز است.
3. نام کاربری و رمز عبور مدیر را تعیین کنید. اطلاعات ورود به‌صورت هش‌شده (scrypt با salt) در `"%ProgramData%\MovieCatalog\data\auth.json"` ذخیره می‌شود.

### ۲. قرار دادن پوسترها در پوشهٔ کتابخانه

پوشهٔ پوسترهای شما در مسیر زیر قرار دارد:

```text
C:\ProgramData\MovieCatalog\Library\
  Movies\
    Action\
      0042- The Matrix 1999.jpg
  Animation\
    0012-Cars.jpg
  Series\
    Breaking Bad.jpg
  Iranian\
    ...
  Games\
    PS4\
      God of War.jpg
    PS5\
      Spider-Man.jpg
```

بلافاصله پس از کپی کردن پوسترها، سرویس آن‌ها را شناسایی و در کاتالوگ نمایش می‌دهد.

### ۳. اتصال گوشی‌ها و رایانه‌های دیگر در شبکهٔ محلی (LAN)

1. روی آیکون سینی سیستم دوبار کلیک کنید تا پنجرهٔ **MovieCatalog Service Status** باز شود.
2. از بخش **LAN URLs (Active Local Interfaces)** آدرس شبکهٔ محلی رایانه (مثلاً `http://192.168.1.50:3000/`) را در مرورگر گوشی یا تبلت مشتریان وارد کنید.
3. **پروفایل شبکه در ویندوز:** نصب‌کننده قانون فایروال `MovieCatalog-Private-LAN` را **فقط برای پروفایل شبکهٔ خصوصی (Private)** تنظیم می‌کند (نه Public). اگر گوشی‌ها وصل نمی‌شوند، در تنظیمات ویندوز بررسی کنید شبکهٔ Wi-Fi یا Ethernet فروشگاه روی حالت **Private network** تنظیم شده باشد.

### ۴. تغییر پورت (اختیاری)

پورت پیش‌فرض `3000` است. برای تغییر آن، فایل `"%ProgramData%\MovieCatalog\config.json"` را با محتوای زیر بسازید یا ویرایش کنید (پورت دلخواه بین `1` تا `65535`):

```json
{
  "port": 3000
}
```

سپس در PowerShell با دسترسی مدیر، قانون فایروال را با پورت جدید همگام‌سازی کرده و سرویس را ریستارت کنید:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\manage-firewall.ps1" -Action ensure -PackageDir "C:\Program Files\MovieCatalog"
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\stop-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\start-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
```

---

## ۵. استفاده از برنامهٔ سینی سیستم (System Tray)

برنامهٔ `MovieCatalog.Tray.exe` به‌صورت **کاربر عادی (بدون نیاز به دسترسی دائم Administrator)** اجرا می‌شود و کنترل روزمرهٔ سرویس را آسان می‌کند:

- **Open MovieCatalog:** باز کردن برنامه در مرورگر پیش‌فرض (`http://localhost:<port>/`).
- **Service status: ...** (یا دوبار کلیک روی آیکون): باز کردن پنجرهٔ **MovieCatalog Service Status** شامل وضعیت سرویس، آمادگی برنامه، آمار کاتالوگ (تعداد فیلم‌ها، بازی‌ها، سفارش‌ها و کلاینت‌های WebSocket)، آدرس محلی، آدرس‌های LAN و گزیدهٔ لاگ‌ها.
- **Start / Restart / Stop:** شروع، راه‌اندازی مجدد یا توقف `MovieCatalogService` بدون نمایش پنجرهٔ UAC.
- **Open logs:** باز کردن پوشهٔ `"%ProgramData%\MovieCatalog\logs"` در Windows Explorer.
- **Exit Tray:** بستن **فقط آیکون سینی سیستم**.

> **نکتهٔ مهم:** بستن پنجرهٔ Status با دکمهٔ `X` آن را فقط در سینی سیستم مخفی می‌کند. همچنین انتخاب گزینهٔ **Exit Tray** تنها آیکون سینی سیستم را می‌بندد و **`MovieCatalogService` در پس‌زمینه همچنان فعال و در حال سرویس‌دهی باقی می‌ماند.** برای بازگرداندن آیکون کافی است از منوی Start گزینهٔ **MovieCatalog System Tray** را اجرا کنید.

---

## ۶. ارتقا به نسخهٔ جدیدتر

1. (توصیه‌شده) پیش از ارتقا، از داده‌های `"%ProgramData%\MovieCatalog"` مطابق بخش ۷ یک نسخهٔ پشتیبان بگیرید.
2. هش `SHA-256` نسخهٔ جدید `MovieCatalog-Setup-x64.exe` را بررسی کنید و فایل نصب را اجرا کنید.
3. نصب‌کننده نسخهٔ قبلی را تشخیص می‌دهد، سرویس و سینی سیستم در حال اجرا را با ایمنی متوقف می‌کند، فایل‌های `"C:\Program Files\MovieCatalog"` را به‌روزرسانی می‌کند، مجوزهای امنیتی (ACL) و قانون فایروال را دوباره تنظیم می‌کند و سرویس را مجدداً اجرا می‌نماید.
4. تمام فایل‌های شما در `"%ProgramData%\MovieCatalog"` (پوسترها، سفارش‌ها، اطلاعات فیلم‌ها، حساب مدیر، پشتیبان‌ها و `config.json`) بدون تغییر باقی می‌مانند. ارتقا چه زمانی که سرویس در حال اجرا باشد و چه زمانی که متوقف باشد کار می‌کند.

---

## ۷. پشتیبان‌گیری و بازیابی (مسیرهای دقیق ProgramData)

ساختار واقعی پوشهٔ داده در `"%ProgramData%\MovieCatalog"` (برگرفته از کد برنامه و سرویس) به این صورت است:

| مسیر | نوع داده | توضیح | نیاز به پشتیبان‌گیری |
|---|---|---|---|
| `"%ProgramData%\MovieCatalog\Library"` | **حیاتی** | پوشه‌های پوسترها (`Movies`، `Animation`، `Series`، `Iranian`، `Games` و سطل زبالهٔ `.trash`) | **بله (ضروری)** |
| `"%ProgramData%\MovieCatalog\data\orders.json"` | **حیاتی** | فهرست سفارش‌های ثبت‌شده | **بله (ضروری)** |
| `"%ProgramData%\MovieCatalog\data\metadata.json"` | **حیاتی** | امتیاز IMDb و خلاصه داستان‌های ثبت‌شده توسط مدیر | **بله (ضروری)** |
| `"%ProgramData%\MovieCatalog\data\auth.json"` | **حیاتی** | حساب و هش رمز عبور مدیر | **بله (ضروری)** |
| `"%ProgramData%\MovieCatalog\data\backups"` | **پشتیبان خودکار** | پشتیبان‌های دوره‌ای خودکار از فایل‌های داده | توصیه‌شده |
| `"%ProgramData%\MovieCatalog\config.json"` | **تنظیمات (اختیاری)** | تنظیمات دلخواه پورت یا مسیر (`port`، `libraryPath`، `dataDir`) | **بله (در صورت وجود)** |
| `"%ProgramData%\MovieCatalog\data\catalog.json"` | کش قابل بازسازی | کش فهرست کاتالوگ (در شروع مجدد بازسازی می‌شود) | اختیاری |
| `"%ProgramData%\MovieCatalog\data\thumbs"` | کش قابل بازسازی | تصاویر بندانگشتی WebP ساخته‌شده توسط `sharp` | اختیاری |
| `"%ProgramData%\MovieCatalog\logs"` | گزارش‌ها | لاگ روزانهٔ برنامه (`app-YYYYMMDD.log`)، لاگ‌های WinSW و لاگ‌های نصب (`pre-install.log`، `post-install.log`، `uninstall.log`) | برای عیب‌یابی |
| `"%ProgramData%\MovieCatalog\run\stop.request"` | فایل کنترلی موقت | نشانهٔ توقف امن سرویس | خیر |

### روش امن پشتیبان‌گیری (PowerShell با دسترسی مدیر)

توقف کوتاه سرویس پیش از کپی تضمین می‌کند هیچ فایلی در حین نوشتن نباشد:

```powershell
$backupDest = "D:\MovieCatalog-Backup-$(Get-Date -Format 'yyyyMMdd-HHmm')"
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\stop-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
New-Item -ItemType Directory -Path $backupDest -Force | Out-Null
Copy-Item -LiteralPath "$env:ProgramData\MovieCatalog\Library" -Destination "$backupDest\Library" -Recurse -Force
Copy-Item -LiteralPath "$env:ProgramData\MovieCatalog\data" -Destination "$backupDest\data" -Recurse -Force
if (Test-Path -LiteralPath "$env:ProgramData\MovieCatalog\config.json") {
  Copy-Item -LiteralPath "$env:ProgramData\MovieCatalog\config.json" -Destination "$backupDest\config.json" -Force
}
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\start-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
```

### روش بازیابی از پشتیبان (PowerShell با دسترسی مدیر)

```powershell
$backupSrc = "D:\MovieCatalog-Backup-YYYYMMDD-HHMM"
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\stop-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
Copy-Item -LiteralPath "$backupSrc\Library\*" -Destination "$env:ProgramData\MovieCatalog\Library" -Recurse -Force
Copy-Item -LiteralPath "$backupSrc\data\*" -Destination "$env:ProgramData\MovieCatalog\data" -Recurse -Force
if (Test-Path -LiteralPath "$backupSrc\config.json") {
  Copy-Item -LiteralPath "$backupSrc\config.json" -Destination "$env:ProgramData\MovieCatalog\config.json" -Force
}
# بازتنظیم مجوزهای امنیتی (ACL) برای LocalService پس از بازیابی فایل‌ها
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\install-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\start-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
```

---

## ۸. حذف برنامه و بازیابی پس از حذف

### حذف استاندارد (با حفظ کامل داده‌ها)

از بخش **Settings ← Apps ← Installed apps** در ویندوز، برنامهٔ **MovieCatalog** را حذف (Uninstall) کنید یا از مسیر زیر اقدام نمایید:

```powershell
& "C:\Program Files\MovieCatalog\unins000.exe"
```

(برای حذف بی‌صدا: `& "C:\Program Files\MovieCatalog\unins000.exe" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`)

**چه چیزهایی حذف می‌شوند؟**
- سرویس `MovieCatalogService` متوقف و حذف می‌شود.
- قانون فایروال `MovieCatalog-Private-LAN` حذف می‌شود.
- اجرای خودکار سینی سیستم (`HKCU\...\Run\MovieCatalogTray`) حذف می‌شود.
- پوشهٔ برنامه در `"C:\Program Files\MovieCatalog"` و میان‌برهای منوی Start حذف می‌شوند.

**چه چیزی حفظ می‌شود؟**
- کل پوشهٔ `"%ProgramData%\MovieCatalog"` (پوسترها، سفارش‌ها، اطلاعات فیلم‌ها، حساب مدیر، پشتیبان‌ها و `config.json`) **کاملاً حفظ می‌شود**. اگر دوباره برنامه را نصب کنید، تمام داده‌های قبلی شما خودکار بارگذاری می‌شوند.

### حذف کامل داده‌ها (اختیاری و برگشت‌ناپذیر)

> **هشدار مخرب (Destructive Action):** دستور زیر **تمامی پوسترها، سفارش‌ها، اطلاعات فیلم‌ها، حساب مدیر و پشتیبان‌ها** را برای همیشه از `"%ProgramData%\MovieCatalog"` پاک می‌کند. **تنها پس از اطمینان از داشتن پشتیبان خارجی و حذف کامل برنامه** از آن استفاده کنید:

```powershell
# هشدار: فقط در صورتی اجرا کنید که مطمئن هستید به هیچ‌یک از داده‌های MovieCatalog نیاز ندارید!
Remove-Item -LiteralPath "$env:ProgramData\MovieCatalog" -Recurse -Force
```

---

## ۹. عیب‌یابی (Troubleshooting)

### ۱. سرویس اجرا نمی‌شود یا بلافاصله متوقف می‌شود
- وضعیت سرویس را بررسی کنید:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\status-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
  ```
- جدیدترین فایل `"%ProgramData%\MovieCatalog\logs\app-YYYYMMDD.log"` و لاگ‌های `MovieCatalogService.*.log` را بررسی کنید.
- اگر `"%ProgramData%\MovieCatalog\config.json"` ساخته‌اید، معتبر بودن ساختار JSON آن را بررسی کنید (فایل JSON خراب عمداً مانع اجرای سرور می‌شود تا داده اشتباهی باز نشود).

### ۲. آیکون سینی سیستم نمایش داده نمی‌شود یا به سرویس وصل نمی‌شود
- بخش آیکون‌های مخفی کنار ساعت (فلش `^`) را چک کنید.
- برای اجرای دستی، از منوی Start گزینهٔ **MovieCatalog System Tray** را بزنید یا `"C:\Program Files\MovieCatalog\tray\MovieCatalog.Tray.exe"` را اجرا کنید.
- اگر پس از ورود به ویندوز اجرا نشد، یک‌بار در حساب کاربری خود دستور ثبت شروع خودکار را اجرا کنید:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\tray\install-tray-startup.ps1"
  ```
- اگر پنجرهٔ Status پیام `Named Pipe telemetry unavailable` نشان می‌دهد، ابتدا مطمئن شوید `MovieCatalogService` در حالت `Running` است و سپس یک‌بار از Tray گزینهٔ **Restart** را بزنید.

### ۳. خطای اشغال بودن پورت (Port 3000 already in use)
- بررسی کنید چه برنامه‌ای پورت `3000` را اشغال کرده است:
  ```powershell
  netstat -ano | findstr :3000
  ```
- برنامهٔ تداخل‌دار را متوقف کنید یا مطابق بخش ۴، پورت دیگری در `"%ProgramData%\MovieCatalog\config.json"` تنظیم کرده و فایروال را با `manage-firewall.ps1` همگام‌سازی کنید.

### ۴. گوشی‌ها یا رایانه‌های دیگر در شبکهٔ محلی (LAN) وصل نمی‌شوند
1. مطمئن شوید گوشی به همان Wi-Fi فروشگاه متصل است (نه اینترنت سیم‌کارت و نه شبکهٔ مهمان/Guest).
2. در تنظیمات شبکهٔ ویندوز، پروفایل شبکه را روی **Private** بگذارید (قانون `MovieCatalog-Private-LAN` عمداً روی Public غیرفعال است).
3. وجود قانون فایروال را در PowerShell بررسی کنید:
   ```powershell
   Get-NetFirewallRule -DisplayName "MovieCatalog-Private-LAN" | Format-List DisplayName,Enabled,Direction,Action,Profile
   ```
4. در مرورگر گوشی آدرس `http://<Server-IP>:3000/api/auth/status` را تست کنید. اگر Timeout گرفتید، گزینهٔ **AP Isolation / Client Isolation** را در تنظیمات مودم/روتر بررسی کنید.

### ۵. همگام‌سازی زنده (WebSocket) بین گوشی و صفحهٔ مدیر کار نمی‌کند
- ابتدا از سالم بودن HTTP روی `http://localhost:3000/api/config` مطمئن شوید.
- صفحهٔ مرورگر را یک‌بار Reload (`Ctrl+F5`) کنید تا نشست WebSocket مجدد متصل شود.
- از نبود پروکسی سیستمی روی آدرس‌های محلی (`127.0.0.1` و `192.168.*`) در تنظیمات شبکهٔ ویندوز مطمئن شوید.

### ۶. خطای دسترسی پوشه / مجوزها (ACL / Access Denied)
- پوشه‌های `data` و `run` و فایل `config.json` داخل `"%ProgramData%\MovieCatalog"` عمداً برای `BUILTIN\Users` فاقد دسترسی نوشتن هستند و فقط برای `SYSTEM`، `Administrators` و `NT AUTHORITY\LocalService` قابل نوشتن‌اند؛ در مقابل پوشهٔ `Library` (و زیرپوشه‌های آن) برای کاربر عادی ویندوز دسترسی `Modify` دارد تا کپی پوسترها (مثلاً با TeraCopy یا افزودن فیلم) بدون خطا انجام شود.
- اگر پس از کپی دستی یا بازیابی پشتیبان، سرویس یا کپی پوستر با خطای دسترسی مواجه شد، در PowerShell با دسترسی مدیر دستور زیر را اجرا کنید تا تمامی مجوزها به‌صورت امن بازتنظیم شوند:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\MovieCatalog\service\install-service.ps1" -PackageDir "C:\Program Files\MovieCatalog"
  ```

### ۷. خطا هنگام نصب یا ارتقا (Installer Failure)
- نصب‌کننده لاگ‌های کامل مراحل نصب را در فایل‌های زیر ذخیره می‌کند:
  - `"%ProgramData%\MovieCatalog\logs\pre-install.log"`
  - `"%ProgramData%\MovieCatalog\logs\post-install.log"`
  - `"%ProgramData%\MovieCatalog\logs\uninstall.log"`
- آخرین خطوط این فایل‌ها علت دقیق خطا (مثلاً اشغال بودن پورت یا خرابی `config.json`) را مشخص می‌کند. در صورت بروز خطا در نصب، داده‌های شما در `"%ProgramData%\MovieCatalog"` پاک نمی‌شوند.

### ۸. هشدار SmartScreen یا عدم تطابق SHA-256
- اگر هش `SHA-256` محاسبه‌شده با `Get-FileHash` با فایل رسمی `.sha256` مطابقت ندارد، فایل آسیب دیده یا دستکاری شده است — **آن را اجرا نکنید** و دوباره از صفحهٔ رسمی GitHub Releases دانلود کنید.
- اگر هش دقیقاً مطابقت دارد ولی SmartScreen هشدار «ناشر ناشناس» می‌دهد، این رفتار برای فایل نصب بدون امضای دیجیتال طبیعی است؛ بدون غیرفعال کردن Windows Defender، از مسیر **More info ← Run anyway** ادامه دهید.
