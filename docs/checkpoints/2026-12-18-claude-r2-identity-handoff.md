# Handoff | R2 זהות, אחסון ומיגרציית Snapshot | Claude | 2026-12-18

> מסמך מסירה לסוכן או לצ'אט הבא. העברית מיועדת לדור. מזהים, נתיבים ופקודות נשארים באנגלית.
> English summary at the end.

## תקציר
- **משימה:** R2, תוספת ראשונה: ADR וחוזה מיגרציה, ניהול זהות, handles דוריים, אחסון ובדיקות. לפי ההחלטות של דור מ-2026-12-18 ולפי E-001–E-004 (#8).
- **מבצע:** Claude. **מאשר:** דור. **סוקר מוצע:** ChatGPT או Codex.
- **ענף:** `claude/project-thread-y9fug7`
- **PR:** [#16](https://github.com/DorManDel/ASCean/pull/16) (draft) מול `feature/living-ocean-v1`. ‏#15 מוזג ל-#7 בקומיט `33b1eb7`, והבסיס הזה מוזג לענף.
- **בסיס:** `33b1eb7`. העבודה התחילה על `e119286`.
- **head עם תיקוני הסקירה:** `95c4c20`
- **סטטוס:** סקירה עצמאית ראשונה התקבלה עם 3 ממצאי P1 ו-P2 אחד. כולם תוקנו (פירוט בסעיף הבא). ממתין לסקירה חוזרת. אין מיזוג ואין פריסה.

## ההחלטות של דור שמומשו
1. `LivingWorld` הוא המנוע הסמכותי היחיד. Legacy World ו-M0 World נשארים כייחוס קפוא ומסומן: הוספתי הערת כותרת בקוד ושורה גלויה אחת בדף M0. לא נמחק ולא שונה שום דבר אחר.
2. R2 לפי E-001–E-004, עם מיגרציה מפורשת של snapshot.

## מה נעשה
1. **ADR** ‏`docs/decisions/ADR-R2-001-identity-storage-snapshot.md`, ועדכון של `docs/DECISIONS.md` ‏(A-024, ‏A-025, ‏R2-001).
2. **זהות** (`identity.ts`): ‏EntityId יציב שלא ממוחזר לעולם, ו-Handle מסוג `{slot, generation}` ‏(uint32). כשמשחררים slot, ה-generation עולה ב-1, ולכן handle ישן מפסיק להצביע על משהו ולא מצביע בטעות על ישות חדשה. slot שה-generation שלו מגיע לתקרה יוצא משימוש. הוא לא מתאפס מחדש.
3. **אחסון** (`storage.ts`): מערך צפוף לכל סוג ישות, עם Swap-and-Pop בזמן הסרה. **סדר העדכון** הוא EntityId עולה, וזה בדיוק סדר המערך של V1. הוא נפרד מ**הסדר הפיזי**, שמשתנה בכל הסרה, ולא נשמר ולא משפיע על הסימולציה.
4. **Snapshot גרסה 2:** השדה `schemaVersion` מתאר את גרסת פורמט הקובץ, והשדה `modelVersion` מתאר את גרסת המודל הביולוגי. נוספה טבלת זהות. `restore` מקבל רק גרסה 2. ‏V1 עובר דרך `migrateSnapshot` בלבד. קבצי trial של V1 נפתחים דרך מיגרציה מפורשת ונבדקים byte-by-byte מול המצב שנראה ב-V1.
5. **ממצא שנדחה מ-R1 טופל:** וקטורי מהירות חייבים להכיל בדיוק את המפתחות `x`/`y`/`z`.

## תיקונים לפי הסקירה (review 6408969254)
1. **P1, שימוש חוזר במזהה:** ‏`SlotTable.allocate` מנפיק את המזהה בעצמו, ו-`EntityStorage.create` הוא אטומי. כל הבדיקות רצות לפני שמשהו משתנה. יצירה שנדחית לא משנה את הזהות, את האחסון ואת סדר העדכון, וגם לא צורכת מזהה.
2. **P1, generation מקסימלי:** יש עכשיו כלל אחד שמשותף לקוד, ל-validator ול-ADR. slot ששוחרר ב-max-1 הופך לפנוי ב-max ומקבל הקצאה אחרונה. כשהוא משתחרר ב-max, הוא יוצא משימוש. בדיקת snapshot ו-restore בכל שלב.
3. **P1, המרת trial מ-V1:** ‏`planV1TrialReplay` מחזיר תוכנית replay ולא `ExperimentResult`. ההמרה הציבורית היא `convertTrialToV2`: היא מריצה replay ומייצאת רשומת V2 קנונית. נבדק שהרשומה שנוצרת משוחזרת בדיוק, מ-JSON ומ-CSV, גם כשיש הסרות ושימוש חוזר ב-slot.
4. **P2:** קובץ V1 שהמערכים בו לא בסדר עולה נדחה, ולא ממוין. ‏`moveDense` ו-`handleAt` בודקים גבולות.

## בדיקות שהורצו בפועל
סביבה: Linux container, ‏Node 24.22.3, ‏Chromium 158 headless, מסכים מדומים.

| פקודה | תוצאה |
|---|---|
| `npm run typecheck` | עבר |
| `npm test` | ‏53 בדיקות TS עברו (מתוכן 26 חדשות ב-R2) ו-13 בדיקות JS עברו |
| `npm run build` | עבר |
| `npm run smoke`, `smoke:dev`, `smoke:living`, `living-browser --dev` (1440/1280/390 px) | עבר. כולל פתיחה של fixture מגרסה V1 דרך ה-UI |
| **golden hashes של R1** | **לא שונו**. כל חמשת התרחישים זהים ברמת הביט, כולל replay |
| בדיקת מוטציה ידנית: לולאת ה-step על הסדר הפיזי | נכשלה כמצופה (golden 4 ובדיקת סדר אחסון). הקוד הוחזר |

**ביצועים** (`benchmarks/living-r2.ts`, ‏7 חזרות, חציון, base ו-R2 באותה ריצה): ‏step ל-10/50/100 דגים, פקודות add/remove, ‏snapshot ו-restore. כל המדדים בטווח ±5% מה-base, ונמדדו שוב אחרי התיקונים. **לא נטען שיפור.** לא נמדדו: heap, ‏GC, דפדפנים, טלפונים פיזיים.

## מה אני צריך ממך
1. **סקירה חוזרת של ה-PR** על `95c4c20`, כדי לוודא שהתיקונים סוגרים את הממצאים.
2. **D2 אושר (2026-12-18):** ‏EntityId נשאר safe integer ‏(2^53), ולא BigInt או מחרוזת. יש מסלול הרחבה מתועד ב-ADR.
3. **אישור מיזוג**, אחרי הסקירה החוזרת.

## המשך מוצע (כל סעיף בתוספת נפרדת)
1. דף Lab שמציג handles, ‏slots ו-Swap-and-Pop על ה-`EntityStorage` האמיתי, לא על הדמו מ-#8.
2. ring buffers לאירועים ולתצפיות, עם מדיניות overflow מפורשת.
3. עמודות SoA לשדות החמים (מיקום, כיוון, מהירות), רק אחרי benchmark שמראה שיפור.
4. Field Dictionary ו-Blueprint resolver ‏(E-002/E-004/E-005). דורש אישור scope.

## הערות טכניות לסוכן הבא
- `tests/fixtures/v1/` הוא תיעוד קפוא של R1. **אסור לייצר אותו מחדש.** `benchmark:living` כותב עכשיו רק ל-`tests/fixtures/v2/`.
- ה-golden test מחשב hash על `projectToV1(snapshot)`. אסור לייצר מחדש את ה-hash-ים רק כדי שהבדיקה תעבור.
- כל חישוב שתלוי בסדר חייב לרוץ על `ordered()` ולא על `dense()`.
- Playwright ב-container: מגדירים `PLAYWRIGHT_BROWSERS_PATH=/tmp/pwb` עם symlink מ-`chromium*-1243` ל-`-1255`.

---

## English summary
R2 increment 1 (Claude). Branch `claude/project-thread-y9fug7`, draft PR #16 targeting `feature/living-ocean-v1` (after #15 merged as `33b1eb7`), review-fix head `95c4c20`. Review 6408969254 fixed: single-use atomic ids (P1), one max-generation rule (P1), canonical V2 conversion of V1 trials via replay (`convertTrialToV2`, P1), rejection of non-ascending V1 order and slot bounds checks (P2). It implements Dor's 2026-12-18 decisions: LivingWorld is authoritative, Legacy and M0 are frozen labeled references, and E-001–E-004 are approved.

What it adds:
- ADR R2-001 with the migration contract.
- `identity.ts`: SlotTable with uint32 generations, a LIFO free list and retire-not-wrap. EntityIds are safe integers and never reused.
- `storage.ts`: per-kind dense Swap-and-Pop stores and an id registry. Update order is ascending EntityId and is separate from physical order.
- Snapshot schema 2 with separate `schemaVersion` and `modelVersion` and a persisted identity table.
- Explicit V1 → V2 migration, `projectToV1` and `migrateTrial`. V1 trials replay through migration and are verified byte-for-byte in the V1 view.
- Exact x/y/z velocity-key validation (the deferred R1 finding).

R1 golden hashes are unchanged, so behavior is bit-identical. Checks run: typecheck, 53 TS tests (26 new in R2) plus 13 JS tests, build, and all browser smokes at desktop and 390 px. Benchmarks are at parity within ±5%, and no improvement is claimed.

D2 accepted by Dor: EntityId stays a safe integer. Next steps: a Lab page on the real storage, ring buffers, hot SoA after a benchmark, and Field Dictionary/Blueprint work after scope approval. No merge or deploy.
