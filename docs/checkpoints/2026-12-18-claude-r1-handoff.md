# Handoff | R1 Living Ocean | Claude | 2026-12-18

> מסמך מסירה לסוכן או לצ'אט הבא. העברית מיועדת לדור. מזהים, נתיבים ופקודות נשארים באנגלית.
> English summary at the end for agents that need it.

## תקציר
- **משימה:** R1 Living Ocean לפי `prompts/CLAUDE_FIRST_SESSION.md` (בענף `docs/claude-onboarding-r01`).
- **מבצע:** Claude. **מאשר:** דור. **סוקר מוצע:** Codex או ChatGPT.
- **ענף:** `feature/claude-living-ocean-r1`
- **PR:** [#15](https://github.com/DorManDel/ASCean/pull/15) (draft) מול `feature/living-ocean-v1` (PR #7)
- **בסיס:** [`355ed60`](https://github.com/DorManDel/ASCean/commit/355ed6011edfb009fd28fbeba16bc3d784bcdbbe)
- **סטטוס:** סקירה עצמאית ראשונה (ChatGPT) התקבלה עם המלצה מותנית לקבל. הערות הבדיקות והביצועים טופלו בקומיט שאחרי ה-handoff. מצב ה-CI מדווח על ה-head הנוכחי של ה-PR, לא על קומיט היסטורי. ממתין להחלטה של דור. אין מיזוג ואין פריסה.

## מה נעשה
1. **ביקורת (קריאה בלבד):** כל הענפים וה-PR-ים תואמים ל-`docs/ai/REPOSITORY_AUDIT.md`. ‏#7 הוא הבסיס היחיד שכבר כולל World, תנועה, מזון, ראייה מוגבלת ו-replay. ‏#7 בנוי על #6, ונושא איתו את קבצי ה-Hub מ-#4. הרצתי מחדש את כל הבדיקות על #7 וכולן עברו: typecheck, ‏34 בדיקות, build וארבע בדיקות smoke בדפדפן. **#7 כבר עמד בכל שערי הקבלה, ולכן לא בניתי מחדש שום מנגנון.**
2. [`39ad4b8`](https://github.com/DorManDel/ASCean/commit/39ad4b8fd1c2210d2588572b127bc0f0b2e77daf): הוספתי את `tests/living-golden.test.ts`. הבדיקה מריצה חמישה תרחישים עם כמה דגים: כל בתי הגידול, reflection, מכשולים, זרם, שינוי פרמטרים, סחיפה פסיבית, הזזה והסרה. ה-hash של כל תרחיש נרשם על הקוד המקורי של #7. ב-Node 22 וב-Node 24 יוצא אותו hash, ו-replay של כל תרחיש משחזר אותו בדיוק.
3. [`3d80681`](https://github.com/DorManDel/ASCean/commit/3d80681bd77a0e1455d7a1795f213d53a8960b4a): כתבתי מחדש את `world.ts`, `models.ts` ו-`trial.ts` בצורה קריאה. **ההתנהגות זהה ברמת הביט.** הוספתי קבועים עם שמות ויחידות, ופיצלתי את `step()` לשישה שלבים: sense, decide, swim, move, ingest, observe.
4. [`bdb3e50`](https://github.com/DorManDel/ASCean/commit/bdb3e50b0fea32a4dcce5352f947a312a3d1e9cf): הוספתי את `docs/LIVING_R1.md`, שמתעד את הבדיקות המדויקות של replay, את המגבלות הידועות ואת שאלת הארכיטקטורה.

## בדיקות שהורצו בפועל
סביבה: Linux container, ‏Node 24.22.3 (בדיקות היחידה גם ב-Node 22.23.5), ‏Chromium 158 headless, מסכים מדומים בלבד.

| פקודה | תוצאה |
|---|---|
| `npm run typecheck` | עבר |
| `npm test` | ‏40 עברו, 0 נכשלו (27 TS, מתוכן 6 golden, ועוד 13 JS) |
| `npm run build` | עבר |
| `npm run smoke`, `npm run smoke:dev` (1280 ו-390 px) | עבר |
| `npm run smoke:living`, `node tests/living-browser.mjs --dev` (1440 ו-390 px) | עבר |
| `npm run benchmark:living` | ה-fixtures שנוצרו מחדש זהים, חוץ מסיומות שורה CRLF |
| GitHub CI | ירוק על `bdb3e50` ועל `79465b4`. על ה-head הנוכחי: ראו את PR #15 |

**לא נבדק:** טלפונים פיזיים, מנועי JS שאינם V8, פרופיילינג ביצועים מעבר ל-meter הקיים, ונגישות.

## החלטות של דור (2026-12-18)
1. `LivingWorld` יהיה המנוע הסמכותי היחיד. ה-World הישן (legacy) וה-World של M0 נשארים כדפי ייחוס קפואים ומסומנים. לא מוחקים אותם ולא מאבדים את הפונקציונליות השימושית שלהם.
2. כיוון R2 מאושר, כולל החלטות E-001–E-004 ו-migration מגורסה של snapshot.
3. R2 יפותח בהדרגה בענף נפרד, בסדר הזה: ADR וחוזה migration, אחר כך ניהול זהויות, handles דוריים, אחסון ובדיקות.

## מה עוד פתוח
- PR #15: כל הערות הסקירה הקטנות טופלו, וה-CI ירוק. מיזוג רק באישור מפורש של דור.

## הערות מהסקירה שנדחו ל-R2
- הוולידציה של וקטורי מהירות ב-snapshot בודקת שיש שלושה ערכים, אבל לא שהמפתחות הם `x`/`y`/`z`. זו בעיה שהייתה קיימת כבר ב-#7, לא רגרסיה של PR #15. היא תטופל יחד עם ה-migration של הסכמה, עם בדיקת import שנדחה.
- המלצות הסוקר ל-R2: ADR; הפרדה בין גרסת סכמה לגרסת מודל; migration מפורש מ-v1; לא לייצר מחדש hash-ים של golden רק כדי שהבדיקות יעברו; הפרדה בין סדר הסימולציה הסמנטי לסדר הפיזי של המערך הצפוף.

## מה חסר לי
- כרגע שום דבר לא חוסם אותי.
- קבצי הייחוס הפרטיים (DeepGlass, Anatomy, Blueprint וכו') לא נחוצים ל-R1. אבקש קובץ ספציפי רק כשמשימה תדרוש אותו.

## איך ממשיכים (המשימות הבאות המוצעות)
1. **R2:** איחוד World ומעבר לזהויות יציבות לפי E-001–E-004, עם בדיקות stale-handle ו-migration של snapshot. הכול ב-PR נפרד שדורש אישור.
2. **Lab:** הצגת קטעי קוד אמיתיים מהמקור, עם הסבר קצר מה, איך ולמה, לפי `docs/LAB_SPEC.md`.
3. **מפרט מנגנון:** עיכול ופסולת שמחוברים ל-ledger של המזון, לפי חוזה ששת השלבים. מפרט בלבד לפני מימוש.

## תהליך העבודה המוצע דרך GitHub
- כל משימה מקבלת ענף משלה ו-PR במצב draft. בסוף כל משימה מצורף קובץ handoff כזה בתיקייה `docs/checkpoints/`.
- סוקר שני (Codex או ChatGPT) כותב review ב-PR. Claude עונה בתוך ה-threads ודוחף תיקונים קטנים. הצעות גדולות עוברות קודם אליך.
- דור מאשר מיזוג. אף סוכן לא ממזג ולא פורס.

## הערות טכניות לסוכן הבא
- ההתקנה של Playwright נחסמת ב-container. הפתרון: `PLAYWRIGHT_BROWSERS_PATH` שמצביע על symlink ל-Chromium המותקן מקומית.
- `npm run benchmark:living` כותב מחדש את `tests/fixtures/living-seed42.csv` עם CRLF. צריך להחזיר את הקובץ לפני commit.
- replay משווה JSON כמחרוזת. לכן אסור לשנות את סדר השדות ב-snapshot, את טקסט האירועים או את סדר הפעולות האריתמטיות בלי לעדכן את גרסת המודל ואת ה-hash-ים ב-golden test.

---

## English summary
R1 Living Ocean (Claude). Branch `feature/claude-living-ocean-r1`. Draft PR #15 targets `feature/living-ocean-v1` (#7) at base `355ed60`. Head `bdb3e50`, CI green, mergeable. No model change: #7 already met every R1 gate. This PR adds a golden determinism test (`39ad4b8`), a bit-identical readability rewrite of the living core (`3d80681`) and `docs/LIVING_R1.md` (`bdb3e50`). Local runs: typecheck, 40 tests, build, 4 browser smokes at desktop and 390 px. Not tested: physical phones, non-V8 engines, profiling. Owner decisions 2026-12-18: LivingWorld is the single authoritative engine; legacy and M0 are frozen labeled references; R2 (E-001–E-004, versioned snapshot migration) is approved and will be built incrementally on a separate branch. PR #15: all small review findings resolved; merge needs explicit approval. Next: R2 World unification, Lab source excerpts, digestion/waste spec. No merge, deploy or PCM write.
