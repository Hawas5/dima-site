# Dima Backend API

Base URL:

```text
http://localhost:3000/api/v1
```

Health check خارج الـprefix:

```http
GET /health
```

## Conventions

- JSON request/response.
- التواريخ اليومية بصيغة `YYYY-MM-DD`.
- الطلبات الخاصة تحتاج:

  ```http
  Authorization: Bearer <accessToken>
  ```

- الخطأ دايمًا بالشكل:

  ```json
  {
    "error": {
      "code": "VALIDATION_ERROR",
      "message": "Request validation failed",
      "details": []
    }
  }
  ```

- `limit` الافتراضي 50 والحد الأقصى 100، و`offset` يبدأ من 0 في القوائم اللي بتدعم Pagination.

## Auth and account

| Method | Endpoint | Auth | Description |
|---|---|---:|---|
| POST | `/auth/register` | No | إنشاء حساب وملف شخصي ورحلة اختيارية |
| POST | `/auth/login` | No | تسجيل الدخول |
| POST | `/auth/refresh` | Refresh token | تدوير Refresh Token وإصدار Access Token جديد |
| POST | `/auth/logout` | Refresh token | إلغاء Refresh Token |
| GET | `/me` | Yes | الحساب والملف الشخصي |
| PATCH | `/me/profile` | Yes | تعديل الاسم/النوع/المنطقة الزمنية/Onboarding |
| GET | `/me/export` | Yes | تصدير بيانات المستخدم، مع فك تشفير مراجعاته وملاحظات الزلّة له |
| DELETE | `/me` | Yes + password | حذف الحساب وكل بياناته المرتبطة |

Register example:

```json
{
  "email": "user@example.com",
  "password": "at-least-10-characters",
  "displayName": "Ahmed",
  "gender": "male",
  "timezone": "Africa/Cairo",
  "onboarding": {},
  "journey": {
    "title": "رحلة ديمة",
    "intention": "الاستمرار على ورد يومي",
    "startDate": "2026-12-24",
    "durationDays": 90,
    "plan": {}
  }
}
```

Auth response:

```json
{
  "user": {
    "id": "uuid",
    "email": "user@example.com",
    "role": "user",
    "displayName": "Ahmed",
    "gender": "male",
    "timezone": "Africa/Cairo"
  },
  "accessToken": "...",
  "refreshToken": "...",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "refreshExpiresAt": "2027-01-23T00:00:00.000Z"
}
```

Refresh:

```json
{ "refreshToken": "..." }
```

## Journeys

| Method | Endpoint | Description |
|---|---|---|
| GET | `/journeys/current` | الرحلة النشطة أو `null` |
| GET | `/journeys?limit=50&offset=0` | كل رحلات المستخدم |
| POST | `/journeys` | إنشاء رحلة؛ تفعيل واحدة جديدة يوقف النشطة السابقة مؤقتًا |
| PATCH | `/journeys/:id` | تعديل رحلة |
| DELETE | `/journeys/:id` | حذف رحلة |

```json
{
  "title": "رحلة ديمة",
  "intention": "بناء عادة ثابتة",
  "startDate": "2026-12-24",
  "durationDays": 90,
  "status": "active",
  "plan": { "focus": "daily-wird" }
}
```

## Daily entries

| Method | Endpoint | Description |
|---|---|---|
| PUT | `/daily-entries/:date` | إنشاء أو تحديث يوم |
| GET | `/daily-entries/:date` | قراءة يوم |
| GET | `/daily-entries?from=2026-12-01&to=2026-12-31` | قائمة أيام |

```json
{
  "journeyId": "uuid-or-null",
  "minimumDay": false,
  "prayers": {
    "fajr": true,
    "dhuhr": true,
    "asr": true,
    "maghrib": false,
    "isha": false
  },
  "nawafil": { "rawatib": true },
  "adhkar": { "morning": true, "evening": false },
  "wirdCount": 100,
  "priorities": ["قراءة الورد"],
  "gratitude": "الحمد لله",
  "notes": null
}
```

لو `completionPercent` مش مبعوتة، السيرفر بيحسبها من الصلوات والأذكار والورد.

## Habits

| Method | Endpoint | Description |
|---|---|---|
| GET | `/habits` | عادات المستخدم |
| POST | `/habits` | إنشاء عادة |
| PATCH | `/habits/:id` | تعديل عادة |
| DELETE | `/habits/:id` | حذف عادة وسجلاتها |
| PUT | `/habits/:id/logs/:date` | تسجيل عدد اليوم |
| GET | `/habit-logs?limit=50&offset=0` | أحدث السجلات |

```json
{
  "name": "الورد اليومي",
  "targetPerDay": 100,
  "unit": "مرة",
  "sortOrder": 1,
  "active": true
}
```

Habit log:

```json
{ "count": 100 }
```

## Slips and recovery

| Method | Endpoint | Description |
|---|---|---|
| POST | `/slips` | تسجيل زلّة وخطة تعافٍ |
| GET | `/slips?limit=50&offset=0` | سجل المستخدم |
| PATCH | `/slips/:id` | تعديل التصنيف/الملاحظة/خطة التعافي/الحالة |

`note` بتتشفر قبل الحفظ وبتتفك لصاحب الحساب بس عند القراءة أو التصدير.

## Reviews

| Method | Endpoint | Description |
|---|---|---|
| PUT | `/reviews/:date` | حفظ أو تحديث مراجعة مشفرة |
| GET | `/reviews/:date` | قراءة مراجعة وفك تشفيرها لصاحبها |
| GET | `/reviews?limit=50&offset=0` | قائمة التواريخ والملخصات غير الحساسة بس |

```json
{
  "summary": { "prayed": true, "minimumDay": false },
  "payload": {
    "note": "نص حساس",
    "toggles": { "salamt": true }
  }
}
```

الـ`payload` بيتحفظ مشفرًا بـ AES-256-GCM. الـ`summary` مش مشفر، فما تحطش فيه نصوص حساسة.

## Green space

| Method | Endpoint | Description |
|---|---|---|
| POST | `/green-space/deeds` | تسجيل عمل؛ إعادة نفس `idempotencyKey` ما بتكررش العمل |
| GET | `/green-space/summary` | إجمالي وتصنيفات وأعمال المساحة الخضراء |
| GET | `/green-space/deeds?limit=50&offset=0` | سجل الأعمال |

```json
{
  "deedKey": "subhan-allah-al-azim",
  "category": "palm",
  "quantity": 1,
  "occurredOn": "2026-12-24",
  "idempotencyKey": "device-generated-unique-id",
  "metadata": {}
}
```

Categories: `palm`, `tree`, `house`, `mosque`, `well`, `treasure`, `other`.

## Offline sync

```http
POST /sync/events
```

```json
{
  "events": [
    {
      "clientEventId": "offline-1",
      "type": "daily_entry.upsert",
      "payload": {
        "entryDate": "2026-12-24",
        "prayers": { "fajr": true },
        "adhkar": {},
        "nawafil": {},
        "wirdCount": 10,
        "priorities": []
      }
    },
    {
      "clientEventId": "offline-2",
      "type": "deed.record",
      "payload": {
        "deedKey": "tasbih",
        "category": "tree",
        "quantity": 4,
        "occurredOn": "2026-12-24",
        "idempotencyKey": "offline-deed-2"
      }
    },
    {
      "clientEventId": "offline-3",
      "type": "habit_log.upsert",
      "payload": {
        "habitId": "uuid",
        "logDate": "2026-12-24",
        "count": 50
      }
    }
  ]
}
```

كل نتيجة حالتها `applied` أو `duplicate` أو `rejected`. الحد الأقصى 100 حدث في الطلب.

## Discover, entitlements, and access codes

| Method | Endpoint | Auth | Description |
|---|---|---:|---|
| GET | `/courses` | No | الكورسات المنشورة |
| GET | `/courses/:slug` | No | كورس ودروسه من غير روابط المحتوى |
| GET | `/courses/:slug/lessons/:lessonSlug/access` | Free or Yes | رابط محتوى الدرس لو مجاني أو عندك Entitlement |
| GET | `/library` | No | عناصر المكتبة المنشورة من غير روابط المحتوى |
| GET | `/library/:slug/access` | Free or Yes | محتوى عنصر المكتبة لو مجاني أو عندك Entitlement |
| GET | `/entitlements` | Yes | صلاحيات المستخدم |
| POST | `/access-codes/redeem` | Yes | استبدال كود وصول |

Redeem:

```json
{ "code": "DIMA-XXXX-XXXX" }
```

الكود بيتنضف من المسافات والشرطات وبيتقارن بالـHash. نفس المستخدم ما يقدرش يستبدل نفس الكود مرتين.

## Admin

كل الـEndpoints دي محتاجة حساب دوره `admin`.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/admin/courses` | إنشاء كورس |
| POST | `/admin/courses/:slug/lessons` | إنشاء درس |
| POST | `/admin/library` | إنشاء عنصر مكتبة |
| POST | `/admin/access-codes` | إنشاء كود وصول؛ الكود الصريح بيظهر في الرد مرة واحدة |

Access code example:

```json
{
  "scopeType": "course",
  "scopeId": "dima-foundations",
  "durationDays": 90,
  "maxUses": 100,
  "expiresAt": null
}
```

لو ما بعتش `code`، السيرفر هيولد واحد ويرجعه مرة واحدة. احفظه فورًا؛ قاعدة البيانات فيها Hash بس.

## Al-Misk

| Method | Endpoint | Auth | Description |
|---|---|---:|---|
| GET | `/misk/posts` | Optional | المنشورات المعتمدة المناسبة للزائر/المستخدم |
| GET | `/misk/posts?mine=true` | Yes | منشوراتي بكل حالاتها وعدد الانتفاع الخاص |
| GET | `/misk/posts?status=pending` | Admin | قائمة مراجعة المنشورات حسب الحالة |
| POST | `/misk/posts` | Yes | إنشاء منشور؛ المصدر إجباري والحالة الافتراضية `pending` |
| PATCH | `/misk/posts/:id` | Admin or author archive | اعتماد/رفض/أرشفة |
| POST | `/misk/posts/:id/benefit` | Yes | تبديل «انتفع بها» |

```json
{
  "body": "أحب الأعمال إلى الله أدومها وإن قل",
  "source": "صحيح البخاري",
  "visibility": "public"
}
```

Visibility: `public`, `same_gender`, `private`.

قواعد الخصوصية:

- مفيش Likes أو عدّادات عامة.
- `privateBenefitCount` بيظهر لصاحب المنشور بس، وبيكون `null` لغيره.
- `benefitedByMe` بيظهر للمستخدم الحالي.
- المنشورات غير المعتمدة ما بتظهرش لغير صاحبها والـAdmin.

## Status codes

- `200` نجاح قراءة/تحديث.
- `201` إنشاء.
- `204` حذف/خروج من غير Body.
- `400` Validation أو كود غير صالح.
- `401` مفيش Token أو Token/بيانات دخول غير صالحة.
- `403` ممنوع، زي محتوى محتاج Entitlement أو Admin.
- `404` السجل مش موجود أو مش ظاهر للمستخدم.
- `409` تعارض، زي بريد مسجل أو كود مستبدل قبل كده.
- `429` Rate limit.
