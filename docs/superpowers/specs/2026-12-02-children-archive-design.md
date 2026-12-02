# Children archive — design

## Intent

An administrator asked how to remove a child who left the institution but has payments. Deletion is refused (`Cannot delete: child has financial records`, also shown when the child has only attendance, meals or notes). Finance history must stay, so the child cannot be deleted; instead it is moved to an **archive** («Архів»): hidden from every working list, kept in history and reports, and restorable with one action.

The word «Вибула» was rejected by the user as odd; the UI uses «Перенести в архів», chip «В архіві», filter «Архів», action «Повернути з архіву».

## Goals

- Staff with `children: edit` archive and restore a child.
- Archived children disappear from working lists and rosters (children list, group rosters, register, daily notes, meals, class-group lessons, school lessons, dashboard, bot linking) but stay in reports and history (finance, payments, charges, attendance for past periods) and in their own card.
- Nothing about money is lost: a child cannot be archived while money or future obligations are open.

## Non-goals

- No automatic archiving (e.g. by enrollment end).
- No change to deletion rules beyond a clearer error message.
- No bulk archive.

## Anti-goals

- An archived child keeps being billed or keeps a debt nobody sees.
- Archiving breaks reports or scope (the child must keep its group and institution).

## Approaches

1. **`archivedAt` on `Child`, group kept** (chosen). Nullable `archivedAt`, `archivedById`, `archiveReason`. The child keeps `groupId`, so scope, institution and reports work unchanged; working queries add `archivedAt: null`.
2. Clear `groupId` on archive. Rejected: children without a group are visible only with scope `all`, and reports lose the institution.
3. Separate archive table / copied rows. Rejected: duplicates data and every relation.

## Rules (decided)

- **Block on open money (user picked option 1).** `POST /children/:id/archive` is refused with 400 while:
  - the child's balance has debt (any non-voided charge with an unpaid open amount, via `finance-calc.ts`) → `Child has a debt`;
  - an active enrollment exists (`endDate` null or after Kyiv today) → existing `Child has an active enrollment`;
  - an active meal order exists for today or later → existing `Child has meal orders`.
- Archiving (one transaction, child row locked `FOR UPDATE`): sets `archivedAt = now`, `archivedById`, `archiveReason` (optional, trimmed ≤ 500); sets `endDate = Kyiv today` on class-group memberships without an end or ending later; revokes active bot links (`revokedAt`, `revokedById`). Already archived → 400 `Child is archived`.
- `POST /children/:id/restore`: clears the three fields; memberships and bot links are not restored. Not archived → 400 `Child is not archived`.
- Writes refused for an archived child with 400 `Child is archived`: new enrollment, adaptation visit, package purchase, class-group member add, meal order (staff and parent), daily attendance / lesson / daily note marks, absence notice, online payment request. Finance writes (manual payments, voids, allocations, change method) stay allowed so a refund or correction is possible. Editing the card (`PATCH /children/:id`) stays allowed.
- Lists: `GET /children` excludes archived by default; `?archived=true` returns only archived. Child views include `archivedAt`, `archiveReason`, `archivedBy {id, firstName, lastName}|null`.
- Rosters and pickers exclude archived children: register, daily notes (expected and roster), meals (orders list, parent menu), class-group lessons (members and guests), school lessons / subgroups, dashboard counts, bot child lookup and linking, users lookup is unaffected.
- Reports keep archived children (history); the debts report shows them only if they have debt (impossible by the rule, but no filter needed).
- Parent cabinet: archived children are omitted from `/me/family`; their child routes answer 404 `Child not found`.
- Delete: message becomes `Cannot delete: child has records` (records may be non-financial). API change for the frontend.
- Rights: `children: edit`, child in scope (404 `Child not found` otherwise). Audit: `recordChange` on `children` with `archivedAt`/`archiveReason` before/after.

## CRM (EduNest main)

- Children list: «Архів» toggle/filter; archived rows show the chip.
- Child card: «Перенести в архів» (dialog with optional reason, shows the blocking error translated), «Повернути з архіву», banner «В архіві з <date>».
- Translations for the new errors and the changed delete message.
- Help: item on archiving (why deletion is refused, what archive hides and keeps, blocking conditions, restore).

## Left to the builder

- Exact list of queries to filter (grep `child.findMany`, roster builders).
- Migration via `migrate diff` + `migrate deploy` (migrate dev is blocked by drift).
