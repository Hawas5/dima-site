# Backend ديمة المستقل

Backend مستقل لموقع وتطبيق **ديمة**، مكتوب بـ Node.js وTypeScript وFastify، وبيستخدم PostgreSQL كمصدر الحقيقة للبيانات. المشروع ده مش مربوط لسه بالواجهة الحالية ولا منشور على أي Hosting؛ هو كود جاهز للربط والنشر بعد ما تختار الاستضافة وقاعدة البيانات.

## اللي موجود

- حسابات: تسجيل، دخول، Refresh Token مع Rotation، خروج، ملف شخصي، تصدير البيانات، حذف الحساب.
- النوع (`gender`) إجباري في التسجيل عشان قواعد الرفقة والمسك بعدين.
- رحلة 90 يوم: إنشاء، الرحلة الحالية، تعديل، أرشفة/حذف.
- يومي: حفظ وقراءة اليوم، الصلوات، النوافل، الأذكار، الورد، الأولويات، الامتنان، ونسبة إنجاز محسوبة في السيرفر.
- العادات وسجلاتها اليومية.
- الزلّة والتعافي، مع تشفير ملاحظة الزلّة.
- مراجعة آخر اليوم، مع تشفير الـpayload الحساس بـ AES-256-GCM قبل الحفظ.
- المساحة الخضراء: تسجيل الأعمال بـ Idempotency Key عشان التكرار أو إعادة الإرسال ما يضاعفش النتيجة، وملخص حسب النوع والعمل.
- مزامنة Offline لليومي والأعمال وسجلات العادات باستخدام `clientEventId`؛ إعادة إرسال نفس الحدث بترجع النتيجة القديمة من غير تطبيق مكرر.
- اكتشف: كورسات ودروس ومكتبة عامة، وحماية محتوى الدرس أو عنصر المكتبة بالـEntitlement.
- أكواد وصول: الكود نفسه مش بيتخزن، بيتخزن Hash بس. الاستبدال بيتم Transactionally وبيعمل Entitlement.
- المسك: المصدر إجباري، المنشور بيبدأ `pending` لحد ما Admin يوافق، ومفيش Likes أو عدّادات عامة. عدد «انتفع بها» بيظهر لصاحب المنشور بس.
- Admin endpoints لإنشاء الكورسات والدروس وعناصر المكتبة وأكواد الوصول.
- CORS من متغيرات البيئة، Rate Limiting، Validation بـ Zod، وأخطاء JSON موحدة.
- Migration Runner، Seed اختياري، Dockerfile، وDocker Compose.
- اختبارات Integration حقيقية باستخدام PGlite ونفس SQL Migration.

## اللي لسه بره النطاق

دي مش نسخة إطلاق كاملة لوحدها. لسه محتاج قرارات وخدمات خارجية قبل الإطلاق العام:

- اختيار Hosting للـAPI وقاعدة PostgreSQL والدومين وHTTPS.
- ربط واجهة Dima Web الحالية بالـAPI بدل التخزين المحلي.
- تأكيد البريد، استعادة كلمة المرور، وإرسال الإيميلات.
- الدفع وWebhooks، لو الفريق قرر يفعّل الدفع.
- رفع الملفات وروابط المحتوى الموقعة قصيرة العمر للقارئ المحمي؛ الـBackend الحالي بيخزن `contentUrl` خارجي وبيتحكم في الوصول إليه.
- الشات/الرفقة والإشعارات الفورية.
- مراجعة شرعية نهائية لقائمة أعمال المساحة الخضراء ومحتوى الكورسات والمسك.
- نسخ احتياطي ومراقبة أخطاء وسياسة خصوصية وحذف/تصدير متوافقة مع بلد الإطلاق.

## البنية

```text
dima-backend/
├── db/migrations/001_init.sql   # مخطط PostgreSQL
├── docs/API.md                  # شرح الـEndpoints
├── examples/frontend-client.ts  # مثال ربط من الواجهة
├── src/
│   ├── app.ts                   # Fastify routes ومنطق الـAPI
│   ├── config.ts                # متغيرات البيئة
│   ├── db.ts                    # PostgreSQL + migration runner
│   ├── security.ts              # كلمات المرور، JWT، التشفير، Hash الأكواد
│   ├── migrate.ts
│   ├── seed.ts
│   └── server.ts
├── test/app.test.ts
├── Dockerfile
└── docker-compose.yml
```

## التشغيل المحلي

المتطلبات:

- Node.js 22 أو أحدث.
- PostgreSQL 15 أو أحدث، أو Docker.

```bash
npm install
cp .env.example .env
```

عدّل `.env`، خصوصًا:

- `DATABASE_URL`
- `JWT_SECRET`: 32 حرف عشوائي على الأقل.
- `REVIEW_ENCRYPTION_KEY`: مفتاح 32 بايت بصيغة Base64.

توليد مفتاح التشفير:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

تشغيل الـMigrations والـSeed الاختياري والسيرفر:

```bash
npm run migrate
npm run seed
npm run dev
```

السيرفر افتراضيًا على:

```text
http://localhost:3000
GET /health
API base: http://localhost:3000/api/v1
```

الـSeed بيعمل كورس ودروس ومكتبة تجريبية للاختبار. لو عايز Admin أو كود وصول تجريبي، املأ `SEED_ADMIN_*` و`SEED_ACCESS_CODE` في `.env` قبل `npm run seed`. الكود نفسه مش بيتحفظ في قاعدة البيانات؛ بيتحفظ الـHash بس. غيّر أو احذف بيانات الـSeed قبل الإطلاق.

## Docker

حط `JWT_SECRET` و`REVIEW_ENCRYPTION_KEY` في البيئة أو ملف `.env` جنب `docker-compose.yml`، وبعدين:

```bash
docker compose up --build
```

الـAPI هيشتغل على `http://localhost:3000`، وقاعدة البيانات على المنفذ `5432`. الـMigrations بتشتغل تلقائيًا عند بدء السيرفر.

ملحوظة: كلمة مرور PostgreSQL في `docker-compose.yml` للتطوير المحلي فقط. في الإنتاج استخدم أسرار الاستضافة وكلمة مرور قوية، وما تعرضش منفذ قاعدة البيانات للإنترنت.

## الاختبارات والبناء

```bash
npm run typecheck
npm test
npm run build
```

الاختبارات بتستخدم PGlite، فمش محتاجة PostgreSQL خارجي. هي بتشغّل نفس ملف الـMigration وبتغطي الحسابات، تدوير Refresh Token، اليومي، منع تكرار أعمال المساحة الخضراء، تشفير المراجعة، أكواد الوصول وصلاحيات الدروس، خصوصية المسك، ومزامنة Offline.

## ربط واجهة ديمة الحالية

1. انشر الـBackend على دومين HTTPS، مثل `https://api.example.com`.
2. في إعدادات الواجهة حط:

   ```env
   VITE_API_URL=https://api.example.com/api/v1
   ```

   الاسم ممكن يختلف حسب أداة بناء الواجهة، لكن الفكرة واحدة: الـFrontend ما يحطش أسرار السيرفر عنده أبدًا.

3. ضيف دومين الواجهة الحقيقي في `CORS_ORIGINS` على السيرفر، مفصول بفواصل لو أكتر من دومين.
4. عند التسجيل أو الدخول، الـAPI بيرجع `accessToken` قصير العمر و`refreshToken` أطول.
5. ابعت الـAccess Token في كل طلب خاص:

   ```http
   Authorization: Bearer <accessToken>
   ```

6. لما الـAccess Token يخلص، نادي `POST /auth/refresh` مرة واحدة، احفظ الزوج الجديد، وكرر الطلب الأصلي. الـRefresh Token القديم بيتلغي فورًا بعد الاستخدام.
7. في تطبيق ويب، الأفضل مستقبلًا تخزين Refresh Token في HttpOnly Secure Cookie من نفس الدومين أو Subdomain موثوق. المثال الحالي بيستخدم Storage Adapter عشان يناسب الويب والتطبيق، لكن لازم تراجع نموذج التخزين حسب طريقة النشر.
8. استبدل قراءة وكتابة `localStorage` في الواجهة تدريجيًا:
   - الحساب والملف: `/auth/*` و`/me`.
   - الرحلة: `/journeys/current`.
   - يومي: `PUT /daily-entries/:date`.
   - المساحة الخضراء: `POST /green-space/deeds` ثم `GET /green-space/summary`.
   - المراجعة: `PUT /reviews/:date`.
   - الكورسات والمكتبة: `/courses` و`/library` وEndpoints الـAccess.
   - المسك: `/misk/posts`.
   - عند انقطاع الشبكة: خزّن الأحداث محليًا وابعتها لـ`POST /sync/events` لما الاتصال يرجع.

مثال TypeScript جاهز في [`examples/frontend-client.ts`](examples/frontend-client.ts)، وتفاصيل الطلبات في [`docs/API.md`](docs/API.md).

## النشر

أي Hosting بيدعم Node وPostgreSQL ينفع، بشرط:

- تشغيل `npm run build` ثم `node dist/src/server.js`، أو استخدام الـDockerfile.
- ضبط كل متغيرات البيئة في لوحة الاستضافة، مش في الكود.
- تفعيل `DATABASE_SSL=true` لو مزود قاعدة البيانات بيطلب SSL.
- تشغيل الـMigrations قبل استقبال الترافيك، أو ترك السيرفر يشغلها عند البدء زي ما هو مهيأ.
- وضع الـAPI خلف HTTPS وReverse Proxy، وتقييد `CORS_ORIGINS` بدومينات ديمة الحقيقية.
- عمل Backups مجدولة واختبار Restore، ومراقبة `/health` والأخطاء.
- عدم تغيير `REVIEW_ENCRYPTION_KEY` بعد وجود بيانات مشفرة إلا بخطة تدوير مفاتيح؛ تغييره من غير خطة هيخلي المراجعات القديمة غير قابلة للفك.

## الأمان والخصوصية

- كلمات المرور بتتحفظ بـ scrypt وSalt عشوائي.
- الـAccess Token JWT قصير العمر، والـRefresh Token عشوائي وبيتحفظ Hash بس وبيتدور مع كل استخدام.
- أكواد الوصول بتتحفظ Hash بس.
- ملاحظات الزلّة وPayload المراجعة مشفرة بـ AES-256-GCM.
- بيانات اليومي والرحلة والعادات لسه بيانات شخصية حساسة حتى لو مش مشفرة على مستوى الحقل؛ حماية قاعدة البيانات والنسخ الاحتياطي وصلاحيات الفريق جزء أساسي من الإطلاق.
- مفيش عدّادات إعجاب عامة في المسك، وعدد الانتفاع خاص بصاحب المنشور.
