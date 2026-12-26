-- Services, part 1 (claude/Poshtiban_PC_Services_In_Person_Design.md): the price list becomes the service list, and a price line keeps the credit price of its day.
CREATE TYPE "ServiceGroup" AS ENUM ('windows', 'software', 'network', 'security', 'files', 'hardware', 'printers');
CREATE TYPE "ServicePlace" AS ENUM ('any', 'in_person', 'office');
ALTER TABLE "price_item" ADD COLUMN "nameEn" TEXT, ADD COLUMN "about" TEXT, ADD COLUMN "aboutEn" TEXT, ADD COLUMN "group" "ServiceGroup" NOT NULL DEFAULT 'software',
  ADD COLUMN "place" "ServicePlace" NOT NULL DEFAULT 'any', ADD COLUMN "sort" INTEGER NOT NULL DEFAULT 100, ALTER COLUMN "credits" DROP NOT NULL;
ALTER TABLE "quote" ADD COLUMN "creditToman" INTEGER NOT NULL DEFAULT 7000;
-- rows already there keep their name, credits and state
UPDATE "price_item" SET "place" = 'in_person' WHERE "kind" = 'onsite';
UPDATE "price_item" SET "group" = 'windows', "place" = 'in_person', "nameEn" = 'Install Windows and drivers', "sort" = 10 WHERE "name" = 'نصب ویندوز و درایورها';
UPDATE "price_item" SET "group" = 'software', "place" = 'any', "nameEn" = 'Install or set up a program', "sort" = 10 WHERE "name" = 'نصب یا راه‌اندازی یک نرم‌افزار';
UPDATE "price_item" SET "group" = 'security', "place" = 'any', "nameEn" = 'Remove viruses and clean the system', "sort" = 10 WHERE "name" = 'ویروس‌زدایی و پاک‌سازی سیستم';
UPDATE "price_item" SET "group" = 'printers', "place" = 'any', "nameEn" = 'Fix a driver or printer problem', "sort" = 10 WHERE "name" = 'رفع مشکل درایور یا چاپگر';
INSERT INTO "price_item" ("id", "group", "name", "nameEn", "credits", "place", "kind", "sort", "updatedAt") VALUES
  (gen_random_uuid(), 'windows', 'رفع خطای ویندوز یا صفحهٔ آبی', 'Fix a Windows error or blue screen', 45, 'any', 'remote', 20, now()),
  (gen_random_uuid(), 'windows', 'رفع کندی و هنگ سیستم', 'Fix a slow or freezing computer', 45, 'any', 'remote', 30, now()),
  (gen_random_uuid(), 'windows', 'ویندوز بالا نمی‌آید', 'Windows won''t start', 60, 'in_person', 'onsite', 40, now()),
  (gen_random_uuid(), 'software', 'نصب و تنظیم آفیس', 'Install and set up Office', 30, 'any', 'remote', 20, now()),
  (gen_random_uuid(), 'software', 'راه‌اندازی ایمیل', 'Set up email', 30, 'any', 'remote', 30, now()),
  (gen_random_uuid(), 'network', 'رفع مشکل اینترنت یا وای‌فای', 'Fix an internet or Wi-Fi problem', 45, 'any', 'remote', 20, now()),
  (gen_random_uuid(), 'network', 'راه‌اندازی مودم یا روتر', 'Set up a modem or router', 45, 'in_person', 'onsite', 30, now()),
  (gen_random_uuid(), 'network', 'اشتراک فایل یا چاپگر در شبکه', 'Share files or a printer on a network', 45, 'any', 'remote', 40, now()),
  (gen_random_uuid(), 'security', 'نصب و تنظیم آنتی‌ویروس', 'Install and set up an antivirus', 30, 'any', 'remote', 20, now()),
  (gen_random_uuid(), 'files', 'تهیهٔ نسخهٔ پشتیبان', 'Make a backup', 45, 'any', 'remote', 20, now()),
  (gen_random_uuid(), 'files', 'انتقال فایل‌ها به کامپیوتر تازه', 'Move files to a new computer', 60, 'any', 'remote', 30, now()),
  (gen_random_uuid(), 'files', 'بازیابی فایل پاک‌شده', 'Recover deleted files', NULL, 'office', 'onsite', 40, now()),
  (gen_random_uuid(), 'hardware', 'ارتقای SSD', 'SSD upgrade', 60, 'in_person', 'onsite', 20, now()),
  (gen_random_uuid(), 'hardware', 'ارتقای رم', 'RAM upgrade', 30, 'in_person', 'onsite', 30, now()),
  (gen_random_uuid(), 'hardware', 'تعویض خمیر حرارتی و سرویس فن', 'Thermal paste and fan service', 60, 'in_person', 'onsite', 40, now()),
  (gen_random_uuid(), 'hardware', 'تعمیر مادربرد و مدار تغذیه', 'Motherboard and power circuit repair', NULL, 'office', 'onsite', 50, now()),
  (gen_random_uuid(), 'printers', 'راه‌اندازی چاپگر', 'Set up a printer', 30, 'any', 'remote', 20, now());
