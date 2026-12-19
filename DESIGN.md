---
name: MEDI-CINE Customer Web App
description: Online booking for one mid-size cinema — direction A "Phòng chiếu" (the screening room)
colors:
  house: "#0b1a1c"
  wall: "#162e31"
  raised: "#1a3539"
  aisle: "#24403f"
  seat-line: "#5e807f"
  screen: "#e4eeec"
  dust: "#9db5b2"
  lamp: "#f4b23e"
  velvet: "#e07280"
  moss: "#6ec49c"
  sky: "#86b9ea"
  berry: "#d8364c"
  berry-deep: "#8f1429"
  seat-regular: "#2c6468"
  seat-vip: "#3d689c"
  seat-couple: "#95405a"
  pine: "#134a42"
  snow: "#f4f8f8"
typography:
  display:
    fontFamily: "Be Vietnam Pro, Commissioner, system-ui, sans-serif"
    fontSize: "3.8125rem"
    fontWeight: 800
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  heading:
    fontFamily: "Be Vietnam Pro, Commissioner, system-ui, sans-serif"
    fontSize: "1.9375rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Commissioner, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Commissioner, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  poster: "4px"
  seat: "6px"
  control: "8px"
  panel: "12px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "48px"
  2xl: "96px"
components:
  button-primary:
    backgroundColor: "{colors.lamp}"
    textColor: "{colors.house}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "12px 16px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.screen}"
    rounded: "{rounded.control}"
    padding: "12px 16px"
  button-disabled:
    backgroundColor: "{colors.aisle}"
    textColor: "{colors.dust}"
    rounded: "{rounded.control}"
  showtime-chip:
    backgroundColor: "{colors.house}"
    textColor: "{colors.screen}"
    rounded: "{rounded.control}"
    padding: "12px 20px"
  panel:
    backgroundColor: "{colors.wall}"
    textColor: "{colors.screen}"
    rounded: "{rounded.panel}"
    padding: "24px"
  age-badge:
    textColor: "{colors.screen}"
    typography: "{typography.label}"
    rounded: "4px"
    padding: "0 6px"
---

# Design System: MEDI-CINE Customer Web App

> Status: v0.7, 18/12/2026 (Phase 9: Christmas layer, self-changing hero, offers, projector sign-in, monthly picks, services, Lumi; D37, D38). Written from the shipped code in
> `src/frontend/` (tokens: `src/index.css` `@theme`), not from intentions.
> Rules and their sources: `docs/analysis and design/UI_Design_Brief.md`.
> Product context: `PRODUCT.md`. Home = the Taste Skill variant with the
> user's changes (D25).

## Overview

**North star: "Phòng chiếu" — the auditorium a moment before the film
starts.** House lights are down, the screen glows silver, and the only warm
light is the projector beam. Posters and stills bring the colour; the
interface stays in the dark around them.

The dark is teal, from the teal-and-orange grade of modern film. It was
chosen after comparing five real cinema sites: the first ink-blue palette was
almost Cinestar's (brief §13). The seat map stays the boldest element.
Every other screen is practical (the customer is there to pick a showtime and
seats in under five minutes, Vision §6), but since Phase 8 (D36) it is no
longer flat: surfaces sit in three tiers, floating layers cast a soft dark
shadow, the top of a page takes the colour of the film's still, and line
icons and small drawings mark navigation and empty states. References measured
15/12/2026: Pathé (the film's colour bleeding into the page), Letterboxd
(three surface tiers, a lit top edge, quiet multi-colour accents).

Anti-references (brief §9, §13): any "AI-made" default (cream + terracotta,
near-black + one neon accent, card kits with grey shadows, ALL-CAPS eyebrows,
long middle-dot meta strings, "→" in buttons).

## Colors

All pairs below were computed with the WCAG 2.1 formula (brief §3.1).

### Primary

- **Đèn chiếu / projector lamp `#f4b23e` (`lamp`)** — the only warm colour.
  Used for exactly four things: the main action, a selected seat, the focus
  ring, and time (countdown, showtimes). 9.57:1 on `house`; text on it is
  `house` (9.57:1).

### Tertiary

- **Ghế nhung / velvet `#e07280` (`velvet`)** — errors, seat conflicts, a hold
  with 60 s or less left. 5.84:1 on `house`, 4.69:1 on `wall`.
- **Rêu / moss `#6ec49c` (`moss`)** — confirmed, valid or successful states only:
  `SUCCESS`, `UNUSED`, `VALID`, `ACTIVE`, `NOW_SHOWING`, and success notices.
  8.52:1 on `house`, 6.83:1 on `wall`.
- **Trời / sky `#86b9ea` (`sky`)** — information and waiting (Phase 8): the
  `PENDING` and `COMING_SOON` badges (border at 60 %, 3.89:1), info notices
  (border 70 %, title `sky`), the "Chờ thanh toán" status line and the bars of
  the admin charts (75 %, 4.57:1 on `wall`). 8.60:1 on `house`, 7.42:1 on
  `wall`, 6.29:1 on `raised`. Never an action: that stays amber.

### Season and logo

- **Quả mọng / berry `#d8364c` (`berry`)** — the logo's film ribbon and the red
  of the Christmas layer. A fill only: 3.86:1 on `house`, 3.10:1 on `wall`
  (enough for graphics, not for text). White text on it 4.61:1. Never an error:
  errors stay `velvet` with an icon and words. `berry-deep` `#8f1429` is its
  shade side.
- **Thông / pine `#134a42` (`pine`)** — seasonal green surface; `screen` text on
  it 8.50:1. Never a status: confirmed states stay `moss`.
- **Tuyết / snow `#f4f8f8` (`snow`)** — snow, fur trim and the film holes of the
  logo (16.65:1 on `house`).

### Neutral

- **Khán phòng / auditorium `#0b1a1c` (`house`)** — page background.
- **Tường / wall `#162e31` (`wall`)** — raised surfaces: panels, inputs,
  skeletons, the sticky bottom bar. 1.25:1 against `house` (was 1.16:1 before
  Phase 8), so a panel reads as a layer without a border doing all the work.
  `screen` 12.07:1, `dust` 6.59:1, `lamp` 7.68:1 on it.
- **Bục / raised `#1a3539` (`raised`)** — the third tier: icon wells, the
  current admin menu item, hovered shortcut tiles; never a
  control fill: `seat-line` is only 3.02:1 on it. `screen` 11.0:1, `dust`
  6.01:1.
- **Lối đi / aisle `#24403f` (`aisle`)** — decorative dividers, SOLD seat edge,
  disabled button fill. 1.60:1, so **never** the only edge of a control.
- **Tay vịn / armrest `#5e807f` (`seat-line`)** — every UI boundary: HELD
  and closed seat outline, input and secondary-button borders, age badge box (4.13:1 on
  `house`, 3.31:1 on `wall`, WCAG 1.4.11).
- **Seat types `#2c6468` / `#3d689c` / `#95405a` (`seat-regular`, `seat-vip`,
  `seat-couple`)** — seat fills only (D37). `screen` numbers on them read 5.67 /
  4.85 / 5.62:1. Against `wall` the fills reach only 2.13 / 2.49 / 2.15:1, so
  each seat keeps an outline of the same hue mixed half with white (6.27 / 6.66
  / 6.17:1). Shape and the VIP diamond still say the type without colour.
- **Màn bạc / silver screen `#e4eeec` (`screen`)** — primary text, the screen
  arc (15.05:1).
- **Bụi sáng / dust in the beam `#9db5b2` (`dust`)** — secondary text,
  captions (8.22:1 on `house`).

### Named Rules

- **The Lamp Rule.** If something is amber it is an action, a selection,
  focus or time. Never decoration, never a heading colour. Two exceptions (D37,
  D38): the reel and hyphen of the logo, and light sources in the Christmas layer
  (bulbs, lanterns, the projector in a scene). A seasonal light never sits on or
  beside a control where it could pass for the action.
- **Sky means "for your information" or "waiting".** Pending and coming-soon
  badges, info notices and chart bars are `sky`; warning notices stay neutral
  (`seat-line` border, triangle icon). Every state still has an icon and words.
- **The Scrim Rule.** Text over a poster or still sits on a `house` scrim. With
  a worst-case white image, `dust` needs ≥ 85 % `house` behind it and `screen`
  ≥ 75 % (computed 20/11/2026). The page-top glow keeps 86 % `house` behind the
  first lines of text (`dust` 5.4:1 over a white still, computed 15/12/2026).
- **Gradients have a job.** The amber projector beam on the seat map, the dark
  scrims over stills, the page-top glow, and the scroll fade on the seat map.
  No gradient as decoration on buttons, cards or text.

## Typography

- **Display: Be Vietnam Pro** 600 / 700 / 800 (D36, 15/12/2026), replacing
  Anybody: designed in Vietnam, so stacked diacritics (ổ, ữ, ế) sit cleanly at
  display sizes, and it reads as a sturdy grotesque, not a stretched one. BHD
  uses it too, but with a different palette and layout, so it is not a copy of
  their look. The shared `.display-wide` utility (name kept so no screen
  changes) sets line-height 1.15, letter-spacing −0.01em and `text-wrap:
  balance`. Sentence case for titles.
- **Text and UI: Commissioner** (variable). Body 16/1.55, lines ≤ 72
  characters. Prices, times, countdown and seat labels use tabular numerals
  (`.tabular`).
- Both fonts load the Vietnamese subset from Google Fonts. Test string:
  "Đặt vé · Ghế đôi · Suất 19:30 · Thứ Bảy 21/11".

### Hierarchy

Scale 1.25 from 16 px: `text-caption` 13 · `step-0` 16 · `step-1` 20 ·
`step-2` 25 · `step-3` 31 · `step-4` 39 · `step-5` 49 · `step-6` 61. Phones
drop the top two steps.

| Role | Token | Where |
|---|---|---|
| Hero movie title | display, `step-6` (`step-4` on phones) | Home hero |
| Page / movie title | display, `step-4`–`step-5` | Details, seat page header |
| Section heading | display, `step-2`–`step-4` | Home rows, panels |
| Item title | Commissioner 600, `step-0`–`step-1` | Poster tiles, summary lines |
| Meta, captions | Commissioner 400, `caption`, `dust` | Duration, genres, legend |

### Named Rules

- **Sentence case everywhere.** No all-caps labels, no tracked-out eyebrows,
  no one-word colour accent in a headline.
- **Section headings may carry a short rule** (`heading-rule`, D36 rule 4,
  option B chosen 17/12/2026): a 40 × 3 px bar under the heading, coloured by
  the section's meaning. `sky` by default (information, coming soon, charts);
  `heading-rule-moss` only for a now-showing or success section (D34). Never
  `lamp`, never on page titles (`h1`), dialogs or item titles. The bar is
  decoration; the heading text carries the meaning. Ratios: sky 8.60:1 on
  house, 6.90:1 on wall; moss 8.52:1 and 6.83:1.
- **Titles are never cut on the details page;** in grids they wrap to 2
  lines then ellipsis, full title in `title`.

## Layout

- Content width 1200 px (`max-w-content`), 12-column grid, 24 px gutters;
  16 px side padding on phones. Spacing on a 4 px base:
  4 · 8 · 12 · 16 · 24 · 32 · 48 · 64 · 96.
- **Desktop first** (1440 → 768 → 375).
- Seat page: map ≈ 8 columns, summary panel ≈ 4 columns, sticky. Below
  1024 px the panel becomes a fixed bottom bar (count, total, countdown,
  main button) and the page gets bottom padding so nothing hides under it.
- Below 768 px the seat map and its row letters scroll together when needed.
  Zoom − / + switches between 28, 36 and 44 px seats. From 768 px the seat
  size comes from the width of the frame and the number of columns: never under
  28 px, at most 40 px, or 48 px in a room of up to 8 columns. The 16-column
  room gets 37 px seats at 1440 and 29 px at 1024, with no sideways scroll.
- Poster grids: 6 columns at 1440, 4 at 1024, 3 at 768, 2 at 375 (catalogue,
  brief §4 screen 1).

## Elevation & Depth

Lit mostly by colour, with depth where something floats (D36 rule 1,
15/12/2026). Tokens in `index.css` `@theme`:

- **Three surface tiers:** `house` page → `wall` panels (1 px `aisle` border)
  → `raised` wells and current items.
- **Lit top edge** `inset-shadow-edge` (`inset 0 1px 0` white at 6 %) on every
  `Panel` and dialog, after Letterboxd's raised items. Static panels get no
  drop shadow.
- **Soft dark shadow** `shadow-float` (two black layers, 60 % and 35 %) only on
  things that float over the page: dialogs, the assistant panel and its
  button. The phone bottom bar on the seat page uses `shadow-float-up`.
  Posters get `shadow-poster`. Shadows are black, never grey, and never on
  every card.
- **Page-top glow** (`components/ui/AmbientGlow.tsx`): every page has a soft
  teal glow at the top (layouts); the seat page, checkout and the e-ticket put
  the film's still behind it, blurred, at 40 %, under a `house` fade (see the
  Scrim Rule). Decorative, `aria-hidden`.
- The only amber glow is still around focused or selected items.

## Shapes

Radius by role, not one value everywhere: posters 4 px, seats 6 px (drawn
with a taller backrest), buttons / inputs / chips 8 px, panels 12 px. Focus
ring: 2 px `lamp`, 2 px offset, on every focusable element.

## Components

### Buttons

- **Primary:** `lamp` fill, `house` text, weight 600, 8 px radius, 12 × 16 px
  padding. One per view ("Giữ ghế", "Tiếp tục", "Xem chi tiết phim").
- **Secondary:** transparent, 1 px `seat-line` border, `screen` text ("Huỷ
  giữ ghế", "Chọn lại ghế").
- **Disabled:** `aisle` fill, `dust` text, `not-allowed` cursor; the reason is
  written next to it, not only implied.
- Labels are a verb + object, and an action keeps its name through the flow.
  No "→" in labels.

### Chips

- **Showtime chip (Home):** start time (tabular, bold) + format, 8 px radius, `seat-line` border, `lamp` border on hover.
  Goes straight to the seat map. A sold-out showtime is not a link: dashed
  border, time struck through, and the words "Hết vé" (not colour only).
- **Showtime slot (details page, F9-03):** a `wall` card, 12 px radius,
  `seat-line` border (3.31:1 on `wall`): start time, "đến HH:mm", format +
  room, free seats. Under 10 seats it says "Chỉ còn n ghế" in `lamp`
  (7.68:1). Hover: `raised` fill, `lamp` border, 2 px lift. Sold out: as above.
  Slots are grouped by Sáng / Chiều / Tối, two per row on phones.
- **Date strip (details page):** one column per day with showtimes
  (`aria-pressed`): "Hôm nay" or the short weekday, then dd/mm. The open day
  has a `wall` fill and a 3 px `lamp` line that slides to it. The day lives in
  the URL (`?date=`). 14 days fit from 1024 px; below that the strip scrolls
  and brings the open day into view.
- **Fact pill (details page):** 36 px high, full radius: length, release date and
  formats with an icon on `raised`; genres as an outline; the age rating with its
  meaning written out on `pine` (8.50:1).
- **Age badge:** rating text in a 1 px `seat-line` box; screen-reader text
  spells out the meaning ("Phân loại T16. Phim dành cho khán giả từ đủ 16 tuổi
  trở lên"). The details page writes the meaning out on screen.

### Cards / Containers

No card chrome on posters: **the poster is the tile** (2:3, 4 px radius). On
hover the image zooms to 1.03 inside its frame and a 2 px `lamp` ring
appears; focus shows the standard ring. A failed image becomes a dark tile
with the title (brief §11.2). Panels (`wall`, 12 px, `aisle` border) hold
summaries, never other panels.

### Inputs / Fields

`wall` fill, 1 px `seat-line` border, 8 px radius, visible label above;
errors in `velvet` under the field (`aria-invalid` + `aria-describedby`)
plus a summary at the top of the form that takes focus and links to each
field. Built on the login / register screen (`pages/LoginPage.tsx`).

### Tabs and switches

- **Segmented tabs** (catalogue Đang chiếu | Sắp chiếu): links in a 1 px
  `seat-line` box, current one `lamp` filled, `aria-current="page"`; each tab
  has its own URL.
- **Sign-in switch** (login Đăng nhập | Đăng ký): two halves of a sunken
  `house` strip on the card, current half `lamp` filled, `aria-pressed`; under a
  hovered half the ribbon red slides in (320 ms). Inside other panels tabs stay
  underlined (a boxed control there reads as a card in a card).

### Dialog

Native `<dialog>` opened with `showModal()` (focus trap and Esc for free):
`wall` panel, 12 px radius, `aisle` border, lit top edge and `shadow-float`,
`house/80` backdrop. The safe
choice ("Ở lại trang này") is secondary and gets focus first; the
destructive one ("Bỏ giữ ghế") is primary. Used before releasing a hold.

### Price summary and status (screens 4–5b)

- **Summary panel:** `wall` panel, sticky on desktop. Hold countdown on top
  (`lamp/10` box, `lamp` text; at 60 s or less `velvet/5` + `velvet`,
  `aria-live` polite); then Tạm tính, Giảm giá (with the code), a
  `seat-line` rule, Phải trả in `step-2` (label and amount on one baseline);
  primary + secondary buttons. The booking page's details end the same way:
  a rule, then Phải trả one step larger. The
  countdown shows in the panel at every width (on phones the panel is where
  the customer decides) and also under the title on phones. The seat table
  is headed "Ghế đã giữ", never "vé": no ticket exists before payment.
- **Itemized lines:** a table from 640 px (Ghế, Loại, Đơn giá, Giảm, Thành
  tiền; numbers right-aligned, tabular), a list on phones. All amounts come
  from the server quote; the page never computes a price.
- **Notices in the panel:** a `velvet`-bordered box with a bold title and
  one sentence saying what happened and what to do ("Giá vé vừa thay đổi",
  "Chưa tạo được đơn đặt vé"); the main button label changes to the needed
  action ("Đồng ý giá mới và tiếp tục", "Thử lại").
- **No labels over headings:** the step bar names the step, so the review page
  title is the movie; on the booking page "Đơn đặt vé đã được tạo." sits under
  the code, not over it. Home keeps "Chiếu hôm nay tại MEDI-CINE" because it
  carries information (it changes when today has no shows left).
- **Booking status:** words plus an icon ("Chờ thanh toán" with a clock),
  never colour alone; the reference set large in the text face
  (Commissioner, semibold, tracked): in the display face O and 0 look
  alike, and people read this code out at the counter. Never
  "Đã thanh toán", a QR ticket or SOLD seats before UC04.
- **Payment action:** the active “Thanh toán giả lập” button uses `lamp` fill
  and `house` text. It prepares the existing booking's payment and opens checkout
  in a separate tab. Loading/expiry disables the action. A ready session exposes
  an explicit checkout link; the original page follows the backend status and
  offers “Xem vé điện tử” only after verified SUCCESS.

### Navigation

Header, three parts: "Menu" (an outlined `wall` button from 640 px, an icon below) and the
search field on the left, the logo (`components/ui/Logo.tsx`, D38) exactly in the middle of the
page, snacks, "Đặt vé" and login / account on the right. "Đang chiếu", "Sắp chiếu" and "Ưu đãi"
are in the menu only, not repeated in the bar. Skip link first in the tab order. The search
field (≥ 1024 px, hidden on the catalogue, which has its own) sends the text to `/movies?q=…`. Signed in, a round person
button on `pine` (with the logo's hat in season) stands right of the bell and opens the
account menu (`layout/AccountMenu.tsx`): the name over the side menu's nebula, "Thông tin cá nhân",
"Vé của tôi" and, below a rule, "Đăng xuất". So the bar holds the same things signed in or not:
"Đặt vé" from 640 px, "Bắp nước" (`pine`, `popcorn` icon) from 1280 px. Booking steps on screens 4–5: Chọn suất → Chọn ghế → Xác nhận →
Thanh toán. Done steps show a ✓ (plus "(đã xong)" for screen readers),
the current step is bold `screen` with `aria-current="step"`, steps to do show
their number. Below 640 px only the current step shows its name (others keep
it for screen readers), so the bar stays on one line. All steps stay full `dust` (no opacity): the bar sits over a
dimmed still on screen 4. The wordmark link has 12 px padding top and bottom
(42 px tap target).

Page titles: every page sets the tab title "<page> | MEDI-CINE"
(`usePageTitle`, e.g. "Chọn ghế: Bò Sữa Bay | MEDI-CINE"; error states name
the error). After a page change (path only), focus moves to `<main>` and a
polite live region reads the new title; focus never shows a ring on `<main>`.
Pages other than Home load their code on first visit (`React.lazy`); the
outlet holds 60 vh while that happens.

### Seat map (signature component)

`src/frontend/src/components/seat-map/`.

- **Screen arc:** silver SVG arc at the top, label "Màn hình"; row 1 is
  nearest the screen.
- **Projector beam:** one soft amber gradient, clipped to a trapezoid, falling
  from under the label across the rows (low opacity, decoration allowed only
  here).
- **Seats** are drawn front-on as armchairs in a 40 × 42 SVG (SWEETBOX
  88 × 42). **Type by shape, repeated by colour:** REGULAR backrest + cushion;
  VIP taller backrest with a small diamond mark in it (`screen`, or `house`
  on a selected seat); SWEETBOX one couple sofa (long backrest, long cushion,
  an armrest at each end) **two columns wide**: one seat, one price for two
  people (`seatSpan()`, UI convention until the API has a width, OQ-05).
  **State by fill + pattern +
  icon:** AVAILABLE type colour + number; selected `lamp` fill + ✓;
  HELD hatch + clock; SOLD `house` fill + `dust` ✕; OUT_OF_SERVICE dashed outline,
  no number, skipped by the keyboard.
- Every seat has a spoken label: "Ghế D7, ghế VIP, 95.000 ₫, còn trống".
- Keyboard: one tab stop (roving tabindex), arrows move between seats and
  skip gaps (up / down picks the seat whose centre is nearest, so a couple
  seat lines up with the two seats above it), Space / Enter toggles.
- **Aisles:** `number` is the real column in the room, the printed number comes
  from `label`. A column no seat touches in any row is an aisle and is 0.6 of a
  seat wide.
- **Type cards** above the map (`SeatTypeCards`): drawing, name and the price the
  server sent. Pressing one dims the other types to 25 %; they stay for sale, and
  selected seats never dim. `aria-pressed`, `lamp` border.
- The map sits in a solid `wall` panel so the season's snow never crosses a seat.
  The state legend is one row under the seats, inside that panel.
- Phones: when seats are hidden past an edge of the scroll frame, that side
  gets a 40 px `wall` fade. Row letters scroll with the seats to avoid overlap. The zoom
  row reads "Vuốt ngang để xem thêm ghế". The fade is a scroll cue, not
  decoration, so it is the third allowed gradient (brief §3.1).
- Page header: small poster, title, age badge, then room, date and time as
  icon facts (tiles from 640 px, plain lines on phones). The summary lists each
  seat with a bar in its type colour, its price and a button that drops it;
  an empty summary shows the `seats` drawing.

### Poster rail

`src/frontend/src/components/movie/MovieRail.tsx` + `PosterTile.tsx`. One
row of posters under a display heading: 5 per view at ≥ 1024 px, 4 at
768, 3 at 640, a swipe row with a peek on phones. Two square 44 px buttons
(< / >, `seat-line` border, `lamp` border on hover) page one view and are
disabled at either end (`aisle` border); invisible (space kept) when the whole
row fits; hidden on phones, where the row is swiped. No visible scrollbar; touch, trackpad, keyboard
and dragging with the mouse all scroll it (`hooks/useDragScroll.ts`), and a drag never
opens a film. On Home a rail moves on by one poster every 5.2 s until the visitor
takes it over; it waits on hover, focus and off screen, and the hero's "Dừng tự
chuyển" stops it too. Hovering or focusing a poster softens it and shows what a
click does ("Đặt vé" or "Chi tiết"). Used for now showing and coming soon
(release date in place of duration).

### Logo (D38)

A capsule, because the name sounds like "medicine", holding cinema instead: a
film reel (`lamp`), a ribbon of film (`berry`) and a play sign (`screen`) inside a
`screen` outline. Next to it the name in Be Vietnam Pro 800 with a `lamp` hyphen.

- Mark 28 px high in the customer header (from 640 px), 24 px in admin and staff;
  the name alone below 640 px. Set `--logo-back` to the surface colour when the
  logo is not on `house`.
- Christmas season: the ribbon becomes a candy cane, the reel a snowflake, and a
  Santa hat sits on the capsule. `lib/season.ts` turns this on and off by date
  (01/12/2026 to 03/01/2027); `?season=off` forces it off for tests and screenshots.
- Pointer on the logo: the reel turns once (900 ms); nothing under reduced motion.
- Tab icon (`public/favicon.svg`): a tilted two-part capsule, reel half and play
  half, because the ribbon does not survive 16 px.
- Never add a cross, a pill face or other medical signs to it.

### Christmas layer (D37)

Phase 9 builds this in steps (`lib/season.ts` is the one on/off switch). It covers
the customer, admin and staff apps; after the last day the app looks as before.

- **One night sky** behind the whole page (`layout/SkyBackdrop.tsx`: a single Milky
  Way band over teal `house`), no per-section velvet or snow slabs. Its brightest
  1 % is toned down in the picture itself, so `dust` text on bare sky measures
  4.1:1 at the very worst 12 px spot and above 4.5:1 on 99.8 % of the area. Panels,
  tables and forms stay opaque `wall`. Sections on Home get one soft light each
  (`hero.css` `band-*`), never an edge.
- **Garland** along the top of the header: one picture of four swags (3840 x 400, drawn
  730 x 76 px) with fairy lights added in code, three to a swag, following its curve; falling snow
  on every page, drawn **behind** panels, seats, tables, QR codes and the scanner.
  Fewer flakes on seat selection, payment, admin and staff.
- **Sleigh** (`components/season/sleigh.ts`): reindeer and sleigh run on one track, one
  full loop, dropping gifts, then stand on the snow at the foot of the hero. It
  flies once per page load; a click on Santa sends it round again.
- **Bells** (`season/bells.ts`): a real recording, downloaded only for the first ride.
  A button beside the hero's pause button switches them off and the choice is kept.
- **Music** (`season/music.ts`, `season/MusicButton.tsx`): one 30-second track on repeat, mixed down to
  a quiet background level (-31 LUFS) in the file itself, because phones ignore a page's volume setting. It starts with
  the visitor's first click or key press (browsers allow no sound before that), keeps playing from page to page,
  and is silent while the tab is hidden or a trailer plays. A sleigh ride goes first: the music waits until Santa
  has landed and the last bell has died away. The button is on every page: bottom left on customer
  pages, opposite Lumi (above the bottom bar while booking on a small screen); in the rail or the header for admin
  and staff. The note is struck through while silent. The choice is kept.
- **Pop-up** (`components/offers/OfferPopup.tsx`): the current offer as a paper coupon
  under the fir garland: the offer's picture on one half, dates, terms and code on the other. Once per session on Home, before Santa flies: closing it is the click that lets browsers play his bells. `?popup=off` for tests.
- **Customer only:** the sleigh, the bells, the pop-up and the sign-in scene. Admin and staff get the sky,
  garland, lights, snow, logo and music, nothing that flies over a table.
- Promotions shown anywhere use codes that exist in the system (D4). Snacks are
  information only ("mua tại quầy").
- Everything that moves stops under reduced motion and while the tab is hidden.

### Home hero (screen 0)

`pages/home/HomeHero.tsx`, slides chosen in `pages/home/heroSlides.ts`. Fills the first
screen alone at one fixed height, so nothing below moves when a slide changes. In
season the order is: **Phim hot tháng 12** (neon title and up to eight posters as
stamps; only films on sale released this month), a film, the cinema's **event**, two
more films, the current **offer**. Out of season only films. The three films are the
team's choice (`HERO_FILMS` in `content/picks.ts`); one without a screening that day gives
its turn to the newest other film. A still with the face in the middle is moved right on wide
screens (`HERO_FACE_RIGHT`), clear of the title. From 1024 to 1280 px `HERO_KEEP_LEFT`
keeps the left part of a still, so the facts line stays off the face. In windows up to 752 px high the list's
pictures get smaller, so it never touches the header. The list at the right is the same narrow column of small
pictures on every slide, without titles: the big title already names the slide (each button
keeps its name for screen readers and as a tooltip). A progress line marks the current one;
on phones the list is a row of bars, and the hero can be swiped. Between 1024 and 1376 px
Lumi stands under the list, so the bell and pause buttons sit to its left.

- A slide lasts 7 s. The clock is a CSS animation, so hover, focus, a hidden tab
  and the button "Dừng tự chuyển" stop it without losing its place. With reduced
  motion there is no clock at all, and the list still works (also ↑ ↓ ← →).
- A film slide shows the still under a scrim, title, badges and at most five
  showtimes of that day, with "5 trong 13 suất" when there are more. When nothing
  is left today the nearest day is named instead.
- The new still is decoded before the change (at most 1.5 s), then wiped in from
  the side; a newer pick made while waiting wins.

### Sign-in scene (screen 3)

`components/season/LoginScene.tsx`, Christmas all year (D37). An old film projector in
the snow throws its light on the card with the form. Pulling (or tapping, or Enter
on) the brass star puts the lamp out, then it flickers back on and Santa flies out
of the lens, round the moon and away. Snow near the pointer is stirred and glows
gold; showing the password switches a torch on in the field (`house` on `#ffe9b8`).
The scene lies behind the card and never takes a key press or click from the form.
Below 1024 px the projector stands on the card. The pictures are `public/art/login-*`.

### Offers (D37)

One file, `content/campaigns.ts`, feeds the hero, the pop-up, Home and `/offers`.
Every code exists in the database (`sql/seed/009_december_offers.sql`) and the
server alone decides whether it applies (D4). A card says what the code gives, its
dates and its conditions; an offer disappears by itself after its last day.
The evening of 24 December and the Christmas pop-up use pictures rendered from one 3D scene: a snowy
teal stage, lit trees and a red bulb-lit sign (24.12, 10%), no people. The event has it wide (sign
right, words left), upright (phones, event card) and as a thumbnail. The sign is decoration (`alt=""`),
the discount is always written as text too, and no text lies over the sign. Every offer, on its ticket
card and in the hero, and the New Year pop-up keep a real photograph of what the offer is about: a film
by the Christmas tree, a couple on a couple seat, a family with popcorn, fireworks. No face or bright
detail under the text.
In the hero's list every slide has a picture: a poster, the offer's photograph, the event's sign, or for
the month's films its number in neon on the same fairy lights as the slide.

### Monthly picks (D37)

`pages/home/MonthlyPicks.tsx`, list in `content/picks.ts`. Five films in the team's own
order, and the page says so: no sales or view count exists, so none is implied. An
outlined digit (`seat-line`) stands behind each poster and fills with `lamp` from the
bottom under the pointer or focus. Swipe row below 1024 px. The section leaves by
itself after the month, or with fewer than three of its films on release.

### Services at the cinema (D37)

`pages/home/Services.tsx`, texts in `content/services.ts`, address `/#dich-vu`; "Bắp
nước" in the header and menu goes to `/#bap-nuoc`. From 1024 px the section stands
still while the page scrolls: the list opens one item at a time, a `lamp` line shows how
far it is, the next picture wipes in from below (picture 1.1 s, text 650 ms). Each title
is a button that scrolls there; folded text is `inert`. Below 1024 px, on low screens and
with reduced motion it is a plain grid with everything visible. Snacks are information
only ("chưa bán kèm").

### Lumi, the assistant (D37)

The capsule usher (`components/assistant/Lumi.tsx`) is the button of the assistant and
stands in its panel. It has no face: its free arm and the little screen on its belly show
the mood. Listening = at rest, waving = greeting, finger up = searching, popcorn = films
found, snowflake = nothing found, open hand = error. The same thing is always said in
words too. It greets once per tab (7 s, from 640 px) and leans over on hover. Every frame
is the same square canvas, never cropped on its own, so the Santa hat of the Christmas
season fits all of them. 88 px square on phones, 132 px with the label "Gợi ý phim" from
640 px, margins included.

### Admin and staff workspace (Phases 2–5)

The same tokens as the customer app, tuned for work at a desk (1440 and 1024
px first). Under 1024 px a `wall` header with a menu button opens the
navigation as a drawer, and lists become cards instead of wide tables.

- **Shell** (`app/AdminLayout.tsx`): a floating `wall` rail, 72 px with icons
  only, that opens to 240 px on hover or when pinned; the logo mark on top, the
  account at the bottom. The current page is a `lamp` icon on a tinted fill; the
  others are `dust` with a `raised` hover. Staff have a top bar, no rail. In
  season the garland hangs clear of the logo (D37). Content sits on `house`.
- **Panel**: the only container (`wall`, 1 px `aisle`, 12 px radius,
  `compact` padding 16–20 px). Panels never nest; a section inside a panel is
  separated by an `aisle` rule.
- **Data table** (`components/ui/DataTable.tsx`): one panel, caption for
  screen readers, `caption`-size `dust` headers, `aisle` row rules, row hover
  `house/40`. Numbers and money are `tabular`, right aligned. Badges, action
  buttons and short values stay on one line (`nowrap` columns, headers never
  wrap); only titles and descriptions wrap. A minimum width keeps columns readable, and the region scrolls on narrow screens. Long lists
  load with **Tải thêm** (cursor pages), never numbered pages.
- **KPI tile** (overview): a compact panel holding a `dt` label in `dust`
  after a 36 px `raised` icon well, the value at `step-3` bold tabular, and
  one `caption` note saying what it counts. Tiles sit in a 1 / 2 / 4 column
  grid. No trend arrows or sparklines: the report has no earlier period to
  compare with.
- **Charts sit beside tables, never instead of them** (D36 rule 3).
  `components/admin/ColumnChart.tsx`: plain CSS columns, no chart library;
  revenue by day in `sky` (75 %, full on hover) over dashed `aisle` guides
  with three `dust` axis values; days without revenue are a 2 px `seat-line`
  tick. The chart is one `role="img"` with a one-sentence summary (total and
  best day); the table keeps the exact numbers for reading, printing and
  screen readers. Shown on the overview for 7 and 30 days and on the report
  grouped by day (2–62 days; longer ranges get the table only). Inline
  revenue bars in tables are `sky` too.
- **Overview shortcuts**: four tiles (icon well, title, one line saying what
  the page does) under "Lối tắt quản trị", in a 1 / 2 / 4 column grid.
- **Forms** open in place, inside one panel above or instead of the list
  (movie, room, showtime, promotion); a single-value edit (one price) uses the
  dialog. Labels sit above fields; `Field` marks required ones, and the form
  has `noValidate` so errors stay in Vietnamese (see Known quirks in the
  handover). The primary button names the action ("Lưu giá", "Lưu khuyến
  mãi", "Tạo phòng chiếu"), and "Huỷ" sits beside it as secondary.
- **Confirm before it cannot be undone**: editing a price, cancelling a
  showtime and deactivating a promotion or movie open a confirmation dialog
  (`ConfirmDialog` or a native `<dialog>`) with the effect written out ("Các đơn đã tạo giữ nguyên giá cũ…"). The safe
  choice gets focus first. Nothing is hard-deleted from the UI.
- **Status badge**: words plus an icon (check, cross, clock, ban, dot). `moss`
  only for confirmed, valid or active states (D34), `velvet` for failed,
  cancelled or invalid ones, `sky` for waiting ones (pending payment, coming
  soon), neutral otherwise (used, inactive, draft).
- **Staff check-in** (`pages/staff/CheckInPage.tsx`): the chosen showtime
  stays in view; camera, QR image and typed code lead to one result panel.
  The decision ("Xác nhận vào rạp") is the only primary button. Rejections
  (used, wrong showtime, outside the admission window) open an
  `alertdialog` that says why and what to do next.

### Icons and drawings (Phase 8)

- **Line icons** (`components/ui/Icon.tsx`): 12 icons on a 24 px grid, 1.75
  stroke, round caps, `currentColor`, drawn for this app (no icon library).
  Always next to a text label, so they are `aria-hidden`. Used in the admin
  menu, KPI tiles and overview shortcuts. Preview: `/dev/ui-kit`.
- **Empty-state drawings** (`components/ui/EmptyIllustration.tsx`): 8 small
  line drawings (tickets, seats, film, search, schedule, reviews, bell,
  promotion) in `seat-line` and `dust` with one `sky` detail; no amber.
  `EmptyState` takes `illustration` (default `film`, `null` for none) and puts
  the drawing beside the text when the box is at least 28 rem wide (container
  query), above it otherwise. The heading and sentence carry the meaning.

### Motion (Phase 6)

Only the moments brief §8 allows, all `transform` / `opacity`, each plays once
(tokens `--animate-*` in `index.css`). Curve `--ease-enter` (strong ease-out)
for everything that enters or is pressed; `--ease-in-out` only for the 60 s beat,
which goes out and back:

| Moment | Where | Motion |
|---|---|---|
| Seat press | `SeatMap` (drawing only, focus ring keeps its size) | `scale(.95)` while pressed, 150 ms transition |
| Seat chosen | `SeatGlyph` tick | from `opacity 0` + `scale(.9)`, 150 ms |
| Seat taken by someone else (2.2.2.2) | `SeatMap` `taken` prop | from `opacity .5` + `scale(1.12)`, 240 ms; the notice follows 60 ms later (`translateY(-4px)`, 200 ms) |
| Total changed | seat page "Tạm tính", checkout "Phải trả" | inner amount keyed on its value: from `opacity .4` + `translateY(3px)`, 160 ms; the `aria-live` element stays mounted |
| Hold starts | seat page panel | timer + actions from `opacity 0` + `scale(.98)`, 200 ms |
| 60 s left | timer boxes (seat page panel, checkout panel) | one beat `scale(1.03)`, 240 ms `--ease-in-out`; text-only timers change colour only (200 ms), a 1.03 beat on small text is invisible |
| Movie switched | Home hero (picker) | still: from `opacity 0` + `scale(1.02)`, 250 ms, over the previous still; text: from `opacity 0` + `translateY(6px)`, 200 ms |
| Day switched | movie details showtime list | whole list from `opacity 0` + `translateY(4px)`, 200 ms, no per-slot stagger; the line under the day slides 300 ms |
| Button press | every pressable button, link-button and time chip | `scale(.985)`, 150 ms `--ease-enter` |
| Logo hovered (D38) | `Logo` | the reel turns once, 900 ms |

Phase 9 (D37) adds longer motion on Home and the sign-in page only: a hero that
changes by itself every 7 s with a visible pause button (it also pauses on hover,
focus and a hidden tab), slowly drifting rails, Santa's ride, the projector's
flicker and pull cord. Booking, admin
and staff keep the 150–250 ms rule; there only snow and lights move.

Not animated on purpose: countdown digits, arrow-key moves on the seat map,
catalogue grid on filter, the PENDING page (no success
moment before payment), page changes. Reduced motion: the same timings as an
opacity fade, no movement; the 60 s beat is dropped.

## Do's and Don'ts

### Do:

- **Do** compute contrast for every new colour pair and write the ratio down.
- **Do** show seat state by shape, pattern and icon as well as colour.
- **Do** keep amber for action, selection, focus and time only.
- **Do** show real data from the API only; a missing image becomes a titled
  dark tile.
- **Do** give every loading view a skeleton in the real layout's shape.
- **Do** keep skeletons static across customer, admin, and staff screens. Avoid looping effects.
- **Do** keep motion to 150–250 ms on `transform` / `opacity`, and respect
  `prefers-reduced-motion`: entrances become a 200 ms fade with no movement,
  transform transitions snap, colour fades stay (`index.css`).
- **Do** theme the browser's own surfaces: text selection `lamp` on `house`,
  caret and native controls `lamp`, scrollbars `seat-line` on `house`.

### Don't:

- **Don't** copy the look of CGV, Lotte, Galaxy, BHD, Moveek or Cinestar.
- **Don't** invent ratings, reviews or audience numbers. Events are written by the
  team; a promotion must have a code that works in the system (D37).
- **Don't** use cream backgrounds, terracotta, neon green, grey card shadows,
  ALL-CAPS eyebrows, "→" in buttons or monospace data labels. A short meta line
  of two or three items may use "·" (D36 rule 5); longer runs become a list or
  separate lines.
- **Don't** use `aisle` as the only edge of a control.
- **Don't** show payment success, a QR ticket or SOLD seats as a result of
  UC03; the booking stays PENDING.
- **Don't** fade sections in on scroll or auto-play trailers. Only the Home hero may
  change by itself, with a pause button (D37).
