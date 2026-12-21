use std::{
    collections::{BTreeMap, HashMap},
    fmt::Write as _,
    sync::OnceLock,
};

use chrono::{DateTime, Datelike, Duration, FixedOffset, Weekday};
use qrcode::{Color, QrCode};

use super::admission::{ADMISSION_WINDOW_AFTER_MINUTES, ADMISSION_WINDOW_BEFORE_MINUTES};
use super::tickets::{TicketDto, TicketStatus};

const REGULAR_TTF: &[u8] = include_bytes!("../../assets/fonts/BeVietnamPro-Regular.ttf");
const BOLD_TTF: &[u8] = include_bytes!("../../assets/fonts/BeVietnamPro-Bold.ttf");

const PAGE_W: f32 = 595.0;
const PAGE_H: f32 = 420.0;

// MEDI-CINE "Phòng chiếu" print palette (RGB 0..1)
const TEAL_DARK: (f32, f32, f32) = (0.043, 0.102, 0.110); // #0b1a1c
const TEAL_DEEP: (f32, f32, f32) = (0.075, 0.165, 0.176); // #132a2d
const AMBER: (f32, f32, f32) = (0.957, 0.698, 0.243); // #f4b23e
const IVORY: (f32, f32, f32) = (0.992, 0.988, 0.976); // #fdfcf9
const STUB_BG: (f32, f32, f32) = (0.957, 0.969, 0.965); // #f4f7f6
const WHITE: (f32, f32, f32) = (1.0, 1.0, 1.0);
const BORDER_SOFT: (f32, f32, f32) = (0.816, 0.859, 0.851); // #d0dbd9
const DIVIDER: (f32, f32, f32) = (0.875, 0.902, 0.894); // #dfe6e4
const INK_PRIMARY: (f32, f32, f32) = (0.067, 0.133, 0.141); // #112224
const INK_MUTED: (f32, f32, f32) = (0.369, 0.463, 0.459); // #5e7675
const INK_LIGHT: (f32, f32, f32) = (0.616, 0.710, 0.698); // #9db5b2

#[derive(Debug)]
struct ParsedFont {
    bbox: [i16; 4],
    ascent: i16,
    descent: i16,
    widths: Vec<u16>,
    cmap: HashMap<u16, u16>,
}

static REGULAR_FONT: OnceLock<ParsedFont> = OnceLock::new();
static BOLD_FONT: OnceLock<ParsedFont> = OnceLock::new();

fn regular_font() -> &'static ParsedFont {
    REGULAR_FONT
        .get_or_init(|| parse_truetype_font(REGULAR_TTF).expect("valid embedded regular font"))
}

fn bold_font() -> &'static ParsedFont {
    BOLD_FONT.get_or_init(|| parse_truetype_font(BOLD_TTF).expect("valid embedded bold font"))
}

#[derive(Clone, Copy)]
enum FontSlot {
    Regular,
    Bold,
}

#[derive(Default)]
struct FontUsage {
    regular: BTreeMap<u16, u16>,
    bold: BTreeMap<u16, u16>,
}

impl FontUsage {
    fn font(&self, slot: FontSlot) -> &'static ParsedFont {
        match slot {
            FontSlot::Regular => regular_font(),
            FontSlot::Bold => bold_font(),
        }
    }

    fn encode(&mut self, slot: FontSlot, text: &str) -> String {
        let font = self.font(slot);
        let used = match slot {
            FontSlot::Regular => &mut self.regular,
            FontSlot::Bold => &mut self.bold,
        };
        let fallback_gid = font.cmap.get(&(b'?' as u16)).copied().unwrap_or(0);
        let mut hex = String::with_capacity(text.len() * 4);
        for ch in text.chars() {
            let cp = u16::try_from(u32::from(ch)).ok();
            let (gid, mapped_cp) = match cp.and_then(|c| font.cmap.get(&c).copied().map(|g| (g, c)))
            {
                Some(pair) => pair,
                None => (fallback_gid, b'?' as u16),
            };
            used.entry(gid).or_insert(mapped_cp);
            let _ = write!(&mut hex, "{gid:04X}");
        }
        hex
    }

    fn measure_pt(&self, slot: FontSlot, size: f32, text: &str) -> f32 {
        let font = self.font(slot);
        let fallback_gid = font.cmap.get(&(b'?' as u16)).copied().unwrap_or(0);
        let total_units: u32 = text
            .chars()
            .map(|ch| {
                let gid = u16::try_from(u32::from(ch))
                    .ok()
                    .and_then(|c| font.cmap.get(&c).copied())
                    .unwrap_or(fallback_gid);
                u32::from(font.glyph_width(gid))
            })
            .sum();
        (total_units as f32) * size / 1000.0
    }
}

impl ParsedFont {
    fn glyph_width(&self, gid: u16) -> u16 {
        self.widths
            .get(usize::from(gid))
            .copied()
            .or_else(|| self.widths.last().copied())
            .unwrap_or(500)
    }
}

/// Extra programme data for the print view only. Older fixtures may lack it.
#[derive(Debug, Clone, Default)]
pub struct TicketDetails {
    pub rating: Option<String>,
    pub duration: Option<i32>,
    pub format: Option<String>,
    pub seat_type: Option<String>,
}

pub fn render_ticket_pdf(ticket: &TicketDto) -> Vec<u8> {
    render_with_details(ticket, &TicketDetails::default())
}

fn arrival_window(open: DateTime<FixedOffset>, close: DateTime<FixedOffset>) -> String {
    let pattern = if open.date_naive() == close.date_naive() {
        "%H:%M"
    } else {
        "%H:%M (%d/%m)"
    };
    format!("{} – {}", open.format(pattern), close.format(pattern))
}

/// A5 landscape. Coordinates are points from the lower left corner.
pub fn render_with_details(ticket: &TicketDto, details: &TicketDetails) -> Vec<u8> {
    use FontSlot::{Bold, Regular};
    const SPLIT: f32 = 391.0;
    const CENTER: f32 = 484.0;
    const LEFT: f32 = 41.0;
    const RIGHT: f32 = 368.0;
    let mut usage = FontUsage::default();
    let mut ops = String::with_capacity(32_768);
    macro_rules! text {
        ($font:expr, $size:expr, $x:expr, $y:expr, $color:expr, $s:expr) => {
            draw_text(&mut ops, &mut usage, $font, $size, $x, $y, $color, $s)
        };
    }
    macro_rules! centered {
        ($font:expr, $size:expr, $x:expr, $y:expr, $color:expr, $s:expr) => {
            draw_text_centered(&mut ops, &mut usage, $font, $size, $x, $y, $color, $s)
        };
    }
    let vn = FixedOffset::east_opt(7 * 3600).unwrap();
    let start = ticket.starts_at.with_timezone(&vn);
    let date = format!(
        "{}, {}",
        vietnamese_weekday(start.weekday()),
        start.format("%d/%m/%Y")
    );
    let window = arrival_window(
        start - Duration::minutes(ADMISSION_WINDOW_BEFORE_MINUTES),
        start + Duration::minutes(ADMISSION_WINDOW_AFTER_MINUTES),
    );
    let (status, accent, action, note) = match ticket.status {
        TicketStatus::Unused => (
            "Chưa sử dụng",
            (0.54, 0.87, 0.70),
            "Quét mã tại cửa phòng chiếu",
            "Mỗi mã QR chỉ dùng một lần. Vui lòng có mặt trước giờ đóng cổng.",
        ),
        TicketStatus::Used => (
            "Đã sử dụng",
            AMBER,
            "Vé đã được soát",
            "Vé này đã được sử dụng và không thể dùng để vào rạp lần nữa.",
        ),
        TicketStatus::Cancelled => (
            "Đã hủy",
            (1.0, 0.63, 0.62),
            "Vé không còn hiệu lực",
            "Vé này đã bị hủy. Vui lòng liên hệ quầy vé nếu cần hỗ trợ.",
        ),
    };
    fill_rect(&mut ops, 18.0, 66.0, 373.0, 278.0, IVORY);
    fill_rect(&mut ops, SPLIT, 66.0, 186.0, 278.0, STUB_BG);
    fill_rect(&mut ops, 18.0, 344.0, 559.0, 58.0, TEAL_DARK);
    // A film reel and diagonal stripes in the masthead.
    fill_circle(&mut ops, 55.0, 373.0, 14.0, AMBER);
    for i in 0..5 {
        let a = std::f32::consts::TAU * i as f32 / 5.0;
        fill_circle(
            &mut ops,
            55.0 + 8.0 * a.sin(),
            373.0 + 8.0 * a.cos(),
            3.4,
            TEAL_DARK,
        );
    }
    fill_circle(&mut ops, 55.0, 373.0, 1.7, TEAL_DARK);
    fill_rect(&mut ops, 55.0, 359.0, 16.0, 2.0, AMBER);
    text!(Bold, 18.5, 79.0, 374.0, AMBER, "MEDI-CINE");
    text!(Regular, 8.0, 80.0, 361.0, WHITE, "VÉ XEM PHIM ĐIỆN TỬ");
    ops.push_str("q\n202 344 182 58 re W n\n");
    for i in 0..13 {
        let x = 206.0 + i as f32 * 16.0;
        stroke_line(&mut ops, x, 340.0, x + 44.0, 406.0, TEAL_DEEP, 1.1, false);
    }
    ops.push_str("Q\n");
    centered!(
        Regular,
        7.6,
        CENTER,
        380.0,
        INK_LIGHT,
        "TRẠNG THÁI KHI XUẤT VÉ"
    );
    centered!(Bold, 13.0, CENTER, 361.0, accent, status);
    fill_rect(&mut ops, 18.0, 342.0, 559.0, 3.0, AMBER);

    // Use the available width before wrapping; reserve a fixed band for metadata.
    let (size, lines) = fit_title(&usage, &ticket.movie_title, RIGHT - LEFT);
    let step = size * 1.25;
    let title_center = if details.rating.is_none() && details.duration.is_none() {
        289.0
    } else if lines.len() == 1 {
        297.0
    } else {
        302.0
    };
    let top = title_center - size * 0.34 + (lines.len() - 1) as f32 * step / 2.0;
    for (i, line) in lines.iter().enumerate() {
        text!(Bold, size, LEFT, top - i as f32 * step, INK_PRIMARY, line);
    }
    let meta_y = if lines.len() == 1 { 258.0 } else { 253.0 };
    let mut x = LEFT;
    if let Some(rating) = details
        .rating
        .as_deref()
        .filter(|s| !s.is_empty() && *s != "UNRATED")
    {
        let w = usage.measure_pt(Bold, 9.0, rating) + 13.0;
        fill_stroke_rect(&mut ops, x, meta_y - 5.0, w, 17.0, STUB_BG, INK_MUTED, 0.7);
        centered!(Bold, 9.0, x + w / 2.0, meta_y, TEAL_DEEP, rating);
        x += w + 12.0;
    }
    if let Some(mins) = details.duration.filter(|m| *m > 0) {
        let duration = match (mins / 60, mins % 60) {
            (0, m) => format!("{m} phút"),
            (h, 0) => format!("{h} giờ"),
            (h, m) => format!("{h} giờ {m:02} phút"),
        };
        text!(Regular, 10.5, x, meta_y, TEAL_DEEP, &duration);
    }
    stroke_line(&mut ops, LEFT, 236.0, RIGHT, 236.0, DIVIDER, 0.85, false);
    stroke_line(&mut ops, LEFT, 153.0, RIGHT, 153.0, DIVIDER, 0.85, false);
    stroke_line(&mut ops, 157.0, 168.0, 157.0, 221.0, DIVIDER, 0.85, false);
    text!(Bold, 8.4, LEFT, 215.0, INK_MUTED, "SUẤT CHIẾU");
    text!(
        Bold,
        22.0,
        LEFT,
        189.0,
        INK_PRIMARY,
        &start.format("%H:%M").to_string()
    );
    text!(Regular, 8.9, LEFT, 170.0, TEAL_DEEP, &date);
    text!(Bold, 8.4, 172.0, 215.0, INK_MUTED, "PHÒNG CHIẾU");
    let room_size = fitted_size(&usage, &ticket.room_name, 100.0, 18.0, 10.0);
    let room_lines = wrap_text(&usage, Bold, room_size, &ticket.room_name, 100.0, 2);
    let room_y = if room_lines.len() == 1 { 190.0 } else { 198.0 };
    for (i, line) in room_lines.iter().enumerate() {
        text!(
            Bold,
            room_size,
            172.0,
            room_y - i as f32 * 12.0,
            INK_PRIMARY,
            line
        );
    }
    if let Some(format) = details.format.as_deref() {
        text!(Regular, 9.0, 172.0, 170.0, TEAL_DEEP, format);
    }
    let kind = match details.seat_type.as_deref() {
        Some("REGULAR") => "Ghế thường",
        Some("SWEETBOX") => "Ghế đôi",
        Some("VIP") => "Ghế VIP",
        _ => "",
    };
    fill_rect(&mut ops, 284.0, 163.0, 84.0, 63.0, TEAL_DARK);
    fill_rect(&mut ops, 284.0, 223.5, 84.0, 2.5, AMBER);
    centered!(Bold, 8.0, 326.0, 210.0, INK_LIGHT, "GHẾ");
    let seat_size = fitted_size(&usage, &ticket.seat_label, 74.0, 21.0, 7.0);
    let seat = truncate_to_width(&usage, Bold, seat_size, &ticket.seat_label, 74.0);
    centered!(
        Bold,
        seat_size,
        326.0,
        194.0 - seat_size * 0.34,
        AMBER,
        &seat
    );
    centered!(Regular, 8.4, 326.0, 172.0, WHITE, kind);

    let (label, range) = match (ticket.status, ticket.used_at) {
        (TicketStatus::Used, Some(time)) => (
            "ĐÃ SOÁT VÉ",
            time.with_timezone(&vn)
                .format("%H:%M · %d/%m/%Y")
                .to_string(),
        ),
        _ => ("GIỜ SOÁT VÉ", window),
    };
    text!(Bold, 8.1, LEFT, 134.0, INK_MUTED, label);
    text!(Bold, 11.0, LEFT, 117.0, INK_PRIMARY, &range);
    text!(Bold, 8.1, 284.0, 134.0, INK_MUTED, "MÃ ĐƠN");
    text!(
        Bold,
        11.0,
        284.0,
        117.0,
        INK_PRIMARY,
        &short_code(&ticket.booking_id)
    );
    stroke_line(&mut ops, LEFT, 105.0, RIGHT, 105.0, DIVIDER, 0.8, false);
    text!(Bold, 8.3, LEFT, 83.0, INK_MUTED, "Tra cứu tại quầy");
    text!(Regular, 8.5, 119.0, 83.0, TEAL_DEEP, &ticket.id);

    centered!(Bold, 8.6, CENTER, 318.0, TEAL_DEEP, "MÃ QR SOÁT VÉ");
    fill_rect(&mut ops, 411.0, 152.0, 146.0, 146.0, WHITE);
    draw_corner_brackets(&mut ops, 410.0, 151.0, 148.0, 13.0, AMBER, 1.6);
    draw_vector_qr(&mut ops, &ticket.qr_text, 413.0, 154.0, 142.0);
    centered!(Bold, 8.0, CENTER, 130.0, INK_MUTED, "MÃ VÉ");
    centered!(
        Bold,
        15.0,
        CENTER,
        110.0,
        TEAL_DARK,
        &short_code(&ticket.id)
    );
    centered!(Regular, 8.7, CENTER, 85.0, TEAL_DEEP, action);
    stroke_line(&mut ops, SPLIT, 76.0, SPLIT, 342.0, BORDER_SOFT, 0.9, true);
    stroke_rect(&mut ops, 18.0, 66.0, 559.0, 336.0, BORDER_SOFT, 0.8);
    for y in [66.0, 402.0] {
        fill_circle(&mut ops, SPLIT, y, 8.0, WHITE);
    }
    stroke_semicircle_top(&mut ops, SPLIT, 66.0, 8.0, BORDER_SOFT, 0.8);
    stroke_semicircle_bottom(&mut ops, SPLIT, 402.0, 8.0, BORDER_SOFT, 0.8);
    fill_rect(&mut ops, 18.0, 20.0, 3.0, 29.0, AMBER);
    text!(Bold, 9.5, 31.0, 39.0, TEAL_DEEP, note);
    text!(
        Regular,
        9.0,
        31.0,
        23.0,
        INK_MUTED,
        if ticket.status == TicketStatus::Unused {
            "Giữ kín mã QR và mã tra cứu. Nếu không quét được, hãy xuất trình vé này tại quầy."
        } else {
            "Vui lòng giữ kín mã QR và mã tra cứu của bạn."
        }
    );
    assemble_unicode_pdf(&ops, &usage)
}

fn fitted_size(usage: &FontUsage, text: &str, width: f32, max: f32, min: f32) -> f32 {
    let measured = usage.measure_pt(FontSlot::Bold, max, text);
    if measured <= width {
        max
    } else {
        (max * width / measured).max(min)
    }
}

fn fit_title(usage: &FontUsage, title: &str, width: f32) -> (f32, Vec<String>) {
    for (size, limit) in [(22.0, 1), (19.0, 1), (18.0, 2), (15.0, 3), (12.0, 4)] {
        let lines = wrap_text(usage, FontSlot::Bold, size, title, width, limit);
        if !lines.iter().any(|s| s.ends_with('…')) {
            return (size, lines);
        }
    }
    (
        10.0,
        wrap_text(usage, FontSlot::Bold, 10.0, title, width, 5),
    )
}

fn vietnamese_weekday(day: Weekday) -> &'static str {
    match day {
        Weekday::Mon => "Thứ Hai",
        Weekday::Tue => "Thứ Ba",
        Weekday::Wed => "Thứ Tư",
        Weekday::Thu => "Thứ Năm",
        Weekday::Fri => "Thứ Sáu",
        Weekday::Sat => "Thứ Bảy",
        Weekday::Sun => "Chủ nhật",
    }
}

fn short_code(id: &str) -> String {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    if clean.is_empty() {
        "MEDICINE".to_owned()
    } else {
        clean.to_ascii_uppercase()
    }
}

fn draw_vector_qr(ops: &mut String, payload: &str, x: f32, y: f32, size: f32) {
    let Ok(code) = QrCode::new(payload.as_bytes()) else {
        return;
    };
    let modules = code.width();
    if modules == 0 {
        return;
    }
    let quiet = 4usize;
    let total = modules + quiet * 2;
    let cell = size / (total as f32);
    // Use a single compound path on an integer grid. Separately rounded rows
    // can leave hairline gaps between modules in PDF viewers.
    let _ = writeln!(ops, "q\n0 0 0 rg\n{cell:.6} 0 0 {cell:.6} {x:.2} {y:.2} cm");
    for row in 0..modules {
        let mut col = 0;
        while col < modules {
            if code[(col, row)] != Color::Dark {
                col += 1;
                continue;
            }
            let start = col;
            while col < modules && code[(col, row)] == Color::Dark {
                col += 1;
            }
            let rx = start + quiet;
            let ry = modules + quiet - row - 1;
            let _ = writeln!(ops, "{rx} {ry} {} 1 re", col - start);
        }
    }
    ops.push_str("f\nQ\n");
}

fn draw_corner_brackets(
    ops: &mut String,
    x: f32,
    y: f32,
    size: f32,
    arm: f32,
    rgb: (f32, f32, f32),
    line_width: f32,
) {
    let x2 = x + size;
    let y2 = y + size;
    let _ = writeln!(
        ops,
        "q\n{line_width:.2} w\n1 J\n{:.3} {:.3} {:.3} RG",
        rgb.0, rgb.1, rgb.2
    );
    // Bottom-left
    let _ = writeln!(
        ops,
        "{x:.2} {:.2} m {x:.2} {y:.2} l {:.2} {y:.2} l S",
        y + arm,
        x + arm
    );
    // Bottom-right
    let _ = writeln!(
        ops,
        "{:.2} {y:.2} m {x2:.2} {y:.2} l {x2:.2} {:.2} l S",
        x2 - arm,
        y + arm
    );
    // Top-left
    let _ = writeln!(
        ops,
        "{x:.2} {:.2} m {x:.2} {y2:.2} l {:.2} {y2:.2} l S",
        y2 - arm,
        x + arm
    );
    // Top-right
    let _ = writeln!(
        ops,
        "{:.2} {y2:.2} m {x2:.2} {y2:.2} l {x2:.2} {:.2} l S",
        x2 - arm,
        y2 - arm
    );
    ops.push_str("Q\n");
}

fn fill_circle(ops: &mut String, cx: f32, cy: f32, r: f32, rgb: (f32, f32, f32)) {
    let k = r * 0.552_284_8;
    let _ = writeln!(
        ops,
        "q\n{:.3} {:.3} {:.3} rg\n\
         {:.2} {:.2} m\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         f\nQ",
        rgb.0,
        rgb.1,
        rgb.2,
        cx + r,
        cy,
        cx + r,
        cy + k,
        cx + k,
        cy + r,
        cx,
        cy + r,
        cx - k,
        cy + r,
        cx - r,
        cy + k,
        cx - r,
        cy,
        cx - r,
        cy - k,
        cx - k,
        cy - r,
        cx,
        cy - r,
        cx + k,
        cy - r,
        cx + r,
        cy - k,
        cx + r,
        cy,
    );
}

fn stroke_semicircle_top(
    ops: &mut String,
    cx: f32,
    cy: f32,
    r: f32,
    rgb: (f32, f32, f32),
    line_width: f32,
) {
    let k = r * 0.552_284_8;
    let _ = writeln!(
        ops,
        "q\n{line_width:.2} w\n{:.3} {:.3} {:.3} RG\n\
         {:.2} {:.2} m\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         S\nQ",
        rgb.0,
        rgb.1,
        rgb.2,
        cx - r,
        cy,
        cx - r,
        cy + k,
        cx - k,
        cy + r,
        cx,
        cy + r,
        cx + k,
        cy + r,
        cx + r,
        cy + k,
        cx + r,
        cy,
    );
}

fn stroke_semicircle_bottom(
    ops: &mut String,
    cx: f32,
    cy: f32,
    r: f32,
    rgb: (f32, f32, f32),
    line_width: f32,
) {
    let k = r * 0.552_284_8;
    let _ = writeln!(
        ops,
        "q\n{line_width:.2} w\n{:.3} {:.3} {:.3} RG\n\
         {:.2} {:.2} m\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n\
         S\nQ",
        rgb.0,
        rgb.1,
        rgb.2,
        cx - r,
        cy,
        cx - r,
        cy - k,
        cx - k,
        cy - r,
        cx,
        cy - r,
        cx + k,
        cy - r,
        cx + r,
        cy - k,
        cx + r,
        cy,
    );
}

fn fill_rect(ops: &mut String, x: f32, y: f32, w: f32, h: f32, rgb: (f32, f32, f32)) {
    let _ = writeln!(
        ops,
        "q\n{:.3} {:.3} {:.3} rg\n{x:.2} {y:.2} {w:.2} {h:.2} re f\nQ",
        rgb.0, rgb.1, rgb.2
    );
}

fn stroke_rect(
    ops: &mut String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    rgb: (f32, f32, f32),
    line_width: f32,
) {
    let _ = writeln!(
        ops,
        "q\n{line_width:.2} w\n{:.3} {:.3} {:.3} RG\n{x:.2} {y:.2} {w:.2} {h:.2} re S\nQ",
        rgb.0, rgb.1, rgb.2
    );
}

#[allow(clippy::too_many_arguments)]
fn fill_stroke_rect(
    ops: &mut String,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    fill: (f32, f32, f32),
    stroke: (f32, f32, f32),
    line_width: f32,
) {
    let _ = writeln!(
        ops,
        "q\n{line_width:.2} w\n{:.3} {:.3} {:.3} rg\n{:.3} {:.3} {:.3} RG\n{x:.2} {y:.2} {w:.2} {h:.2} re B\nQ",
        fill.0, fill.1, fill.2, stroke.0, stroke.1, stroke.2
    );
}

#[allow(clippy::too_many_arguments)]
fn stroke_line(
    ops: &mut String,
    x1: f32,
    y1: f32,
    x2: f32,
    y2: f32,
    rgb: (f32, f32, f32),
    line_width: f32,
    dashed: bool,
) {
    ops.push_str("q\n");
    let _ = writeln!(ops, "{line_width:.2} w");
    if dashed {
        ops.push_str("[4 3] 0 d\n");
    }
    let _ = writeln!(
        ops,
        "{:.3} {:.3} {:.3} RG\n{x1:.2} {y1:.2} m {x2:.2} {y2:.2} l S\nQ",
        rgb.0, rgb.1, rgb.2
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_text(
    ops: &mut String,
    usage: &mut FontUsage,
    slot: FontSlot,
    size: f32,
    x: f32,
    y: f32,
    rgb: (f32, f32, f32),
    text: &str,
) {
    let font_name = match slot {
        FontSlot::Regular => "/F1",
        FontSlot::Bold => "/F2",
    };
    let encoded = usage.encode(slot, text);
    let _ = writeln!(
        ops,
        "BT\n{:.3} {:.3} {:.3} rg\n{font_name} {size:.2} Tf\n1 0 0 1 {x:.2} {y:.2} Tm\n<{encoded}> Tj\nET",
        rgb.0, rgb.1, rgb.2
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_text_centered(
    ops: &mut String,
    usage: &mut FontUsage,
    slot: FontSlot,
    size: f32,
    center_x: f32,
    y: f32,
    rgb: (f32, f32, f32),
    text: &str,
) {
    let width = usage.measure_pt(slot, size, text);
    draw_text(ops, usage, slot, size, center_x - width / 2.0, y, rgb, text);
}

fn wrap_text(
    usage: &FontUsage,
    slot: FontSlot,
    size: f32,
    text: &str,
    max_width: f32,
    max_lines: usize,
) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() {
        return vec![String::new()];
    }

    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();

    for (idx, word) in words.iter().enumerate() {
        let candidate = if current.is_empty() {
            (*word).to_owned()
        } else {
            format!("{current} {word}")
        };
        if usage.measure_pt(slot, size, &candidate) <= max_width {
            current = candidate;
            continue;
        }
        if lines.len() + 1 >= max_lines {
            let remaining = if current.is_empty() {
                words[idx..].join(" ")
            } else {
                format!("{current} {}", words[idx..].join(" "))
            };
            lines.push(truncate_to_width(usage, slot, size, &remaining, max_width));
            return lines;
        }
        if current.is_empty() {
            lines.push(truncate_to_width(usage, slot, size, word, max_width));
        } else {
            lines.push(current);
            current = (*word).to_owned();
        }
    }

    if !current.is_empty() {
        lines.push(truncate_to_width(usage, slot, size, &current, max_width));
    }
    lines
}

fn truncate_to_width(
    usage: &FontUsage,
    slot: FontSlot,
    size: f32,
    text: &str,
    max_width: f32,
) -> String {
    if usage.measure_pt(slot, size, text) <= max_width {
        return text.to_owned();
    }
    let ellipsis = "…";
    let mut out = String::new();
    for ch in text.chars() {
        let mut candidate = out.clone();
        candidate.push(ch);
        candidate.push_str(ellipsis);
        if usage.measure_pt(slot, size, &candidate) > max_width {
            break;
        }
        out.push(ch);
    }
    out.push_str(ellipsis);
    out
}

fn assemble_unicode_pdf(content_stream: &str, usage: &FontUsage) -> Vec<u8> {
    let reg = regular_font();
    let bold = bold_font();

    let reg_widths = build_widths_array(reg, &usage.regular);
    let bold_widths = build_widths_array(bold, &usage.bold);
    let reg_tounicode = build_tounicode_cmap(&usage.regular);
    let bold_tounicode = build_tounicode_cmap(&usage.bold);

    let mut pdf =
        Vec::with_capacity(REGULAR_TTF.len() + BOLD_TTF.len() + content_stream.len() + 4096);
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let mut offsets = Vec::with_capacity(14);

    write_str_obj(
        &mut pdf,
        &mut offsets,
        1,
        "<< /Type /Catalog /Pages 2 0 R >>",
    );
    write_str_obj(
        &mut pdf,
        &mut offsets,
        2,
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    );
    write_str_obj(
        &mut pdf,
        &mut offsets,
        3,
        &format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W:.0} {PAGE_H:.0}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 10 0 R >> >> >>"
        ),
    );
    write_stream_obj(&mut pdf, &mut offsets, 4, "", content_stream.as_bytes());

    write_font_objects(
        &mut pdf,
        &mut offsets,
        5,
        "BeVietnamPro-Regular",
        reg,
        REGULAR_TTF,
        &reg_widths,
        &reg_tounicode,
    );
    write_font_objects(
        &mut pdf,
        &mut offsets,
        10,
        "BeVietnamPro-Bold",
        bold,
        BOLD_TTF,
        &bold_widths,
        &bold_tounicode,
    );

    let xref_offset = pdf.len();
    let total_objects = offsets.len() + 1;
    let _ = write!(
        &mut pdf_writer(&mut pdf),
        "xref\n0 {total_objects}\n0000000000 65535 f \n"
    );
    for offset in &offsets {
        let _ = writeln!(&mut pdf_writer(&mut pdf), "{offset:010} 00000 n ");
    }
    let _ = write!(
        &mut pdf_writer(&mut pdf),
        "trailer\n<< /Size {total_objects} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
    );

    pdf
}

#[allow(clippy::too_many_arguments)]
fn write_font_objects(
    pdf: &mut Vec<u8>,
    offsets: &mut Vec<usize>,
    base_obj_id: usize,
    ps_name: &str,
    font: &ParsedFont,
    ttf_bytes: &[u8],
    widths_array: &str,
    tounicode_cmap: &str,
) {
    let cid_id = base_obj_id + 1;
    let desc_id = base_obj_id + 2;
    let file_id = base_obj_id + 3;
    let cmap_id = base_obj_id + 4;

    write_str_obj(
        pdf,
        offsets,
        base_obj_id,
        &format!(
            "<< /Type /Font /Subtype /Type0 /BaseFont /{ps_name} /Encoding /Identity-H /DescendantFonts [{cid_id} 0 R] /ToUnicode {cmap_id} 0 R >>"
        ),
    );
    write_str_obj(
        pdf,
        offsets,
        cid_id,
        &format!(
            "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{ps_name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {desc_id} 0 R /CIDToGIDMap /Identity /DW 500 /W [{widths_array}] >>"
        ),
    );
    write_str_obj(
        pdf,
        offsets,
        desc_id,
        &format!(
            "<< /Type /FontDescriptor /FontName /{ps_name} /Flags 32 /FontBBox [{} {} {} {}] /ItalicAngle 0 /Ascent {} /Descent {} /CapHeight 700 /StemV 80 /FontFile2 {file_id} 0 R >>",
            font.bbox[0], font.bbox[1], font.bbox[2], font.bbox[3], font.ascent, font.descent
        ),
    );
    write_stream_obj(
        pdf,
        offsets,
        file_id,
        &format!(" /Length1 {}", ttf_bytes.len()),
        ttf_bytes,
    );
    write_stream_obj(pdf, offsets, cmap_id, "", tounicode_cmap.as_bytes());
}

fn build_widths_array(font: &ParsedFont, used: &BTreeMap<u16, u16>) -> String {
    let mut out = String::new();
    for &gid in used.keys() {
        let w = font.glyph_width(gid);
        let _ = write!(&mut out, "{gid} [{w}] ");
    }
    out
}

fn build_tounicode_cmap(used: &BTreeMap<u16, u16>) -> String {
    let mut out = String::from(
        "/CIDInit /ProcSet findresource begin\n\
         12 dict begin\n\
         begincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n\
         /CMapType 2 def\n\
         1 begincodespacerange\n\
         <0000> <FFFF>\n\
         endcodespacerange\n",
    );
    let entries: Vec<(u16, u16)> = used.iter().map(|(&gid, &cp)| (gid, cp)).collect();
    for chunk in entries.chunks(100) {
        let _ = writeln!(&mut out, "{} beginbfchar", chunk.len());
        for &(gid, cp) in chunk {
            let _ = writeln!(&mut out, "<{gid:04X}> <{cp:04X}>");
        }
        out.push_str("endbfchar\n");
    }
    out.push_str(
        "endcmap\n\
         CMapName currentdict /CMap defineresource pop\n\
         end\n\
         end\n",
    );
    out
}

fn write_str_obj(pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, obj_id: usize, dict: &str) {
    offsets.push(pdf.len());
    let _ = write!(&mut pdf_writer(pdf), "{obj_id} 0 obj\n{dict}\nendobj\n");
}

fn write_stream_obj(
    pdf: &mut Vec<u8>,
    offsets: &mut Vec<usize>,
    obj_id: usize,
    extra_dict: &str,
    data: &[u8],
) {
    offsets.push(pdf.len());
    let _ = write!(
        &mut pdf_writer(pdf),
        "{obj_id} 0 obj\n<< /Length {}{extra_dict} >>\nstream\n",
        data.len()
    );
    pdf.extend_from_slice(data);
    pdf.extend_from_slice(b"\nendstream\nendobj\n");
}

struct ByteWriter<'a>(&'a mut Vec<u8>);

fn pdf_writer(buf: &mut Vec<u8>) -> ByteWriter<'_> {
    ByteWriter(buf)
}

impl std::fmt::Write for ByteWriter<'_> {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        self.0.extend_from_slice(s.as_bytes());
        Ok(())
    }
}

fn parse_truetype_font(data: &[u8]) -> Result<ParsedFont, &'static str> {
    let num_tables = usize::from(read_u16(data, 4)?);
    let mut tables = HashMap::with_capacity(num_tables);
    for i in 0..num_tables {
        let rec = 12 + i * 16;
        if rec + 16 > data.len() {
            return Err("truncated table directory");
        }
        let tag = [data[rec], data[rec + 1], data[rec + 2], data[rec + 3]];
        let offset = usize::try_from(read_u32(data, rec + 8)?).map_err(|_| "table offset")?;
        let length = usize::try_from(read_u32(data, rec + 12)?).map_err(|_| "table length")?;
        if offset
            .checked_add(length)
            .is_none_or(|end| end > data.len())
        {
            return Err("table out of bounds");
        }
        tables.insert(tag, (offset, length));
    }

    let (head_off, _) = *tables.get(b"head").ok_or("missing head")?;
    let upem = read_u16(data, head_off + 18)?;
    if upem == 0 {
        return Err("zero unitsPerEm");
    }
    let scale_i16 = |v: i16| -> i16 {
        let scaled = (i32::from(v) * 1000) / i32::from(upem);
        i16::try_from(scaled).unwrap_or(v)
    };
    let bbox = [
        scale_i16(read_i16(data, head_off + 36)?),
        scale_i16(read_i16(data, head_off + 38)?),
        scale_i16(read_i16(data, head_off + 40)?),
        scale_i16(read_i16(data, head_off + 42)?),
    ];

    let (hhea_off, _) = *tables.get(b"hhea").ok_or("missing hhea")?;
    let ascent = scale_i16(read_i16(data, hhea_off + 4)?);
    let descent = scale_i16(read_i16(data, hhea_off + 6)?);
    let num_h_metrics = usize::from(read_u16(data, hhea_off + 34)?);

    let (maxp_off, _) = *tables.get(b"maxp").ok_or("missing maxp")?;
    let num_glyphs = usize::from(read_u16(data, maxp_off + 4)?);

    let (hmtx_off, _) = *tables.get(b"hmtx").ok_or("missing hmtx")?;
    let mut widths = Vec::with_capacity(num_glyphs);
    let mut last_width = 500u16;
    for i in 0..num_glyphs {
        if i < num_h_metrics {
            let raw = read_u16(data, hmtx_off + i * 4)?;
            let scaled = (u32::from(raw) * 1000 + u32::from(upem) / 2) / u32::from(upem);
            last_width = u16::try_from(scaled).unwrap_or(1000);
        }
        widths.push(last_width);
    }

    let (cmap_off, _) = *tables.get(b"cmap").ok_or("missing cmap")?;
    let cmap = parse_cmap_format4(data, cmap_off)?;

    Ok(ParsedFont {
        bbox,
        ascent,
        descent,
        widths,
        cmap,
    })
}

fn parse_cmap_format4(data: &[u8], cmap_off: usize) -> Result<HashMap<u16, u16>, &'static str> {
    let subtables = usize::from(read_u16(data, cmap_off + 2)?);
    let mut chosen_sub = None;
    for i in 0..subtables {
        let rec = cmap_off + 4 + i * 8;
        let platform_id = read_u16(data, rec)?;
        let encoding_id = read_u16(data, rec + 2)?;
        let rel_off = usize::try_from(read_u32(data, rec + 4)?).map_err(|_| "cmap offset")?;
        let sub_off = cmap_off.checked_add(rel_off).ok_or("cmap overflow")?;
        if read_u16(data, sub_off)? != 4 {
            continue;
        }
        if (platform_id, encoding_id) == (3, 1) {
            chosen_sub = Some(sub_off);
            break;
        }
        if platform_id == 0 && chosen_sub.is_none() {
            chosen_sub = Some(sub_off);
        }
    }

    let st = chosen_sub.ok_or("missing cmap format 4 subtable")?;
    let seg_count_x2 = usize::from(read_u16(data, st + 6)?);
    let seg_count = seg_count_x2 / 2;

    let end_codes_off = st + 14;
    let start_codes_off = end_codes_off + seg_count_x2 + 2;
    let id_delta_off = start_codes_off + seg_count_x2;
    let id_range_off = id_delta_off + seg_count_x2;

    let mut map = HashMap::with_capacity(512);
    for i in 0..seg_count {
        let end = read_u16(data, end_codes_off + i * 2)?;
        let start = read_u16(data, start_codes_off + i * 2)?;
        if start == 0xFFFF && end == 0xFFFF {
            break;
        }
        let delta = read_u16(data, id_delta_off + i * 2)?;
        let ro_pos = id_range_off + i * 2;
        let range_offset = usize::from(read_u16(data, ro_pos)?);

        for cp in start..=end {
            let gid = if range_offset == 0 {
                cp.wrapping_add(delta)
            } else {
                let glyph_pos = ro_pos + range_offset + usize::from(cp - start) * 2;
                let raw = read_u16(data, glyph_pos)?;
                if raw == 0 { 0 } else { raw.wrapping_add(delta) }
            };
            if gid != 0 {
                map.insert(cp, gid);
            }
        }
    }
    Ok(map)
}

fn read_u16(data: &[u8], offset: usize) -> Result<u16, &'static str> {
    let slice = data.get(offset..offset + 2).ok_or("unexpected eof")?;
    Ok(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_i16(data: &[u8], offset: usize) -> Result<i16, &'static str> {
    let slice = data.get(offset..offset + 2).ok_or("unexpected eof")?;
    Ok(i16::from_be_bytes([slice[0], slice[1]]))
}

fn read_u32(data: &[u8], offset: usize) -> Result<u32, &'static str> {
    let slice = data.get(offset..offset + 4).ok_or("unexpected eof")?;
    Ok(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

#[cfg(test)]
mod tests {
    use chrono::{TimeZone, Utc};

    use super::*;
    use crate::domain::tickets::{build_qr_image_url, build_qr_payload};

    #[test]
    fn embedded_fonts_cover_vietnamese_diacritics() {
        let sample = "Đơn Hàng Ma Ám — Phòng 7 · Thứ Hai · HỢP LỆ · CHƯA SỬ DỤNG · ĐÃ HUỶ · Chúc bạn có buổi xem phim trọn vẹn.";
        for font in [regular_font(), bold_font()] {
            for ch in sample.chars() {
                let cp = u16::try_from(u32::from(ch)).unwrap();
                assert!(
                    font.cmap.contains_key(&cp),
                    "missing glyph for character '{ch}' (U+{cp:04X})"
                );
            }
        }
    }

    #[test]
    fn unicode_pdf_embeds_vietnamese_tounicode_and_vector_qr() {
        let ticket = TicketDto {
            id: "15895b42-ab87-4649-93d2-c4eaf98073c2".to_owned(),
            booking_id: "1606699f-94e8-482b-9ccc-8d4f762c82f1".to_owned(),
            movie_id: "mov_demo_01".to_owned(),
            movie_title: "Đơn Hàng Ma Ám".to_owned(),
            room_id: "rm_demo_07".to_owned(),
            room_name: "Phòng 7".to_owned(),
            showtime_id: "shw_demo_01".to_owned(),
            starts_at: Utc.with_ymd_and_hms(2026, 12, 21, 7, 40, 0).unwrap(),
            seat_id: "seat_h4".to_owned(),
            seat_label: "H4".to_owned(),
            status: TicketStatus::Unused,
            qr_text: build_qr_payload("15895b42-ab87-4649-93d2-c4eaf98073c2", 1),
            qr_image_url: build_qr_image_url(
                "https://medi-cine.local",
                "15895b42-ab87-4649-93d2-c4eaf98073c2",
            ),
            used_at: None,
        };

        let pdf = render_ticket_pdf(&ticket);
        assert!(pdf.starts_with(b"%PDF-1.4\n"));
        assert!(pdf.ends_with(b"%%EOF\n"));

        let text = String::from_utf8_lossy(&pdf);
        assert!(text.contains("/Subtype /Type0"));
        assert!(text.contains("/Subtype /CIDFontType2"));
        assert!(text.contains("/Encoding /Identity-H"));
        assert!(text.contains("/BeVietnamPro-Bold"));
        // Verify Vietnamese 'Đ' (U+0110) and 'ò' (U+00F2) appear in ToUnicode CMap
        assert!(text.contains("<0110>"));
        assert!(text.contains("<00F2>"));
        // Verify QR vector rectangles are drawn
        assert!(text.contains(" 1 re\nf\nQ"));
        assert!(text.contains("/MediaBox [0 0 595 420]"));
    }

    #[test]
    fn title_fits_the_printable_band() {
        let usage = FontUsage::default();
        for title in [
            "Đơn Hàng Ma Ám",
            "Đấu Trường Sinh Tử: Bình Minh Ngày Chiêu Quân",
            &"Phim điện ảnh ".repeat(14),
            &"W".repeat(200),
        ] {
            let (size, lines) = fit_title(&usage, title, 327.0);
            assert!(lines.len() as f32 * size * 1.25 <= 63.0);
            for line in lines {
                assert!(usage.measure_pt(FontSlot::Bold, size, &line) <= 327.0);
            }
        }
    }

    #[test]
    fn arrival_window_handles_same_day_and_midnight_rollover() {
        let vn = FixedOffset::east_opt(7 * 3600).unwrap();
        let same_day = arrival_window(
            vn.with_ymd_and_hms(2026, 12, 21, 14, 10, 0).unwrap(),
            vn.with_ymd_and_hms(2026, 12, 21, 14, 55, 0).unwrap(),
        );
        assert_eq!(same_day, "14:10 – 14:55");

        let cross_midnight = arrival_window(
            vn.with_ymd_and_hms(2026, 12, 21, 23, 45, 0).unwrap(),
            vn.with_ymd_and_hms(2026, 12, 22, 0, 30, 0).unwrap(),
        );
        assert_eq!(cross_midnight, "23:45 (21/12) – 00:30 (22/12)");
    }
}
