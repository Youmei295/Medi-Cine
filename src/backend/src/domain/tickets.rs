use chrono::{DateTime, SecondsFormat, Utc};
use qrcode::{Color, QrCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// OpenAPI `TicketStatus` enum (`UNUSED`, `USED`, `CANCELLED`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TicketStatus {
    Unused,
    Used,
    Cancelled,
}

impl TicketStatus {
    pub fn parse_db(value: &str) -> Option<Self> {
        match value {
            "UNUSED" => Some(Self::Unused),
            "USED" => Some(Self::Used),
            "CANCELLED" => Some(Self::Cancelled),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Unused => "UNUSED",
            Self::Used => "USED",
            Self::Cancelled => "CANCELLED",
        }
    }
}

/// OpenAPI `Ticket` schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketDto {
    pub id: String,
    pub booking_id: String,
    pub movie_id: String,
    pub movie_title: String,
    pub room_id: String,
    pub room_name: String,
    pub showtime_id: String,
    pub starts_at: DateTime<Utc>,
    pub seat_id: String,
    pub seat_label: String,
    pub status: TicketStatus,
    pub qr_text: String,
    pub qr_image_url: String,
    pub used_at: Option<DateTime<Utc>>,
}

/// OpenAPI `TicketPending` schema returned with HTTP `202 Accepted`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TicketPendingDto {
    pub booking_id: String,
    pub booking_status: String,
    pub ticket_issuance_status: String,
    pub retry_after_seconds: u32,
}

/// Builds a deterministic, signed-looking opaque QR payload (`>= 20` chars, `<= 2048` chars)
/// bound to the booking item and ticket public ID.
pub fn build_qr_payload(ticket_public_id: &str, booking_item_id: i64) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"medi-cine-ticket-v1:");
    hasher.update(ticket_public_id.as_bytes());
    hasher.update(b":");
    hasher.update(booking_item_id.to_be_bytes());
    let sig = hex::encode(hasher.finalize());
    format!("MC1:{ticket_public_id}:{}", &sig[..24])
}

/// Builds the owner-protected HTTPS URL for `getTicketQrImage`.
pub fn build_qr_image_url(public_base_url: &str, ticket_id: &str) -> String {
    let base = public_base_url.trim_end_matches('/');
    format!("{base}/api/v1/tickets/{ticket_id}/qr")
}

/// Encodes `qr_text` into a valid grayscale PNG image (`image/png`) with quiet zone.
pub fn render_qr_png(qr_text: &str) -> Result<Vec<u8>, String> {
    let code = QrCode::new(qr_text.as_bytes()).map_err(|e| format!("QR encode error: {e}"))?;
    let modules = code.width();
    let quiet = 4usize;
    let scale = 6usize;
    let dim = (modules + quiet * 2) * scale;

    // PNG raw scanlines: each row starts with filter byte 0 (None), followed by grayscale pixels.
    let mut raw = Vec::with_capacity(dim * (dim + 1));
    for py in 0..dim {
        raw.push(0u8);
        let my = py / scale;
        for px in 0..dim {
            let mx = px / scale;
            let is_dark = mx >= quiet
                && my >= quiet
                && mx < modules + quiet
                && my < modules + quiet
                && code[(mx - quiet, my - quiet)] == Color::Dark;
            raw.push(if is_dark { 0x00 } else { 0xFF });
        }
    }

    Ok(encode_grayscale_png(dim as u32, dim as u32, &raw))
}

/// Renders a minimal, standards-compliant PDF 1.4 e-ticket document (`application/pdf`)
/// containing the ticket metadata, usage status, and QR text payload.
pub fn render_ticket_pdf(ticket: &TicketDto) -> Vec<u8> {
    let starts_str = ticket.starts_at.to_rfc3339_opts(SecondsFormat::Secs, true);
    let used_str = ticket
        .used_at
        .map(|t| t.to_rfc3339_opts(SecondsFormat::Secs, true))
        .unwrap_or_else(|| "N/A".to_owned());

    let lines = [
        "MEDI-CINE E-TICKET".to_owned(),
        format!("Ticket ID: {}", ticket.id),
        format!("Booking ID: {}", ticket.booking_id),
        format!("Movie: {}", ticket.movie_title),
        format!("Room: {}", ticket.room_name),
        format!("Showtime: {starts_str}"),
        format!("Seat: {}", ticket.seat_label),
        format!("Status: {}", ticket.status.as_str()),
        format!("Used At: {used_str}"),
        format!("QR Payload: {}", ticket.qr_text),
    ];

    let mut content = String::from("BT\n/F1 12 Tf\n50 760 Td\n18 TL\n");
    for (idx, line) in lines.iter().enumerate() {
        let escaped = escape_pdf_text(line);
        if idx == 0 {
            content.push_str(&format!("({escaped}) Tj\n"));
        } else {
            content.push_str(&format!("T* ({escaped}) Tj\n"));
        }
    }
    content.push_str("ET\n");

    build_minimal_pdf(&content)
}

fn escape_pdf_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            _ => out.push('?'),
        }
    }
    out
}

fn build_minimal_pdf(stream_content: &str) -> Vec<u8> {
    let objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_owned(),
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_owned(),
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n".to_owned(),
        format!(
            "4 0 obj\n<< /Length {} >>\nstream\n{}endstream\nendobj\n",
            stream_content.len(),
            stream_content
        ),
        "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n".to_owned(),
    ];

    let mut pdf = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n");

    let mut offsets = Vec::with_capacity(objects.len());
    for obj in &objects {
        offsets.push(pdf.len());
        pdf.extend_from_slice(obj.as_bytes());
    }

    let xref_offset = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", objects.len() + 1).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn encode_grayscale_png(width: u32, height: u32, raw_scanlines: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    // Standard 8-byte PNG signature
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    // IHDR chunk: 8-bit grayscale (color type 0)
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8); // bit depth
    ihdr.push(0); // color type: grayscale
    ihdr.push(0); // compression
    ihdr.push(0); // filter
    ihdr.push(0); // interlace
    write_png_chunk(&mut out, b"IHDR", &ihdr);

    // IDAT chunk using uncompressed zlib stored blocks (RFC 1950 + RFC 1951)
    let zlib_data = zlib_store(raw_scanlines);
    write_png_chunk(&mut out, b"IDAT", &zlib_data);

    // IEND chunk
    write_png_chunk(&mut out, b"IEND", &[]);
    out
}

fn write_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let crc = crc32_png(chunk_type, data);
    out.extend_from_slice(&crc.to_be_bytes());
}

fn zlib_store(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 64);
    // Zlib header: CMF=0x78 (deflate, 32K window), FLG=0x01 (no dict, check bits)
    out.push(0x78);
    out.push(0x01);

    let mut pos = 0;
    while pos < data.len() {
        let chunk_len = (data.len() - pos).min(65535);
        let is_final = pos + chunk_len == data.len();
        out.push(if is_final { 0x01 } else { 0x00 });
        let len_u16 = chunk_len as u16;
        out.extend_from_slice(&len_u16.to_le_bytes());
        out.extend_from_slice(&(!len_u16).to_le_bytes());
        out.extend_from_slice(&data[pos..pos + chunk_len]);
        pos += chunk_len;
    }

    let adler = adler32(data);
    out.extend_from_slice(&adler.to_be_bytes());
    out
}

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65521;
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + u32::from(byte)) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn crc32_png(chunk_type: &[u8; 4], data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in chunk_type.iter().chain(data.iter()) {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;

    #[test]
    fn qr_png_has_valid_png_signature_and_iend() {
        let payload = build_qr_payload("tkt_demo_01", 42);
        assert!(payload.len() >= 20);
        let png = render_qr_png(&payload).expect("QR PNG should render");
        assert_eq!(&png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        assert!(png.ends_with(b"IEND\xAE\x42\x60\x82"));
    }

    #[test]
    fn ticket_pdf_has_valid_header_and_eof() {
        let ticket = TicketDto {
            id: "tkt_demo_01".to_owned(),
            booking_id: "bkg_demo_01".to_owned(),
            movie_id: "mov_demo_01".to_owned(),
            movie_title: "Godzilla Trừ Không".to_owned(),
            room_id: "rm_demo_01".to_owned(),
            room_name: "Room A".to_owned(),
            showtime_id: "shw_demo_01".to_owned(),
            starts_at: Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap(),
            seat_id: "seat_a1".to_owned(),
            seat_label: "A1".to_owned(),
            status: TicketStatus::Unused,
            qr_text: build_qr_payload("tkt_demo_01", 1),
            qr_image_url: build_qr_image_url("https://medi-cine.local", "tkt_demo_01"),
            used_at: None,
        };
        let pdf = render_ticket_pdf(&ticket);
        assert!(pdf.starts_with(b"%PDF-1.4\n"));
        assert!(pdf.ends_with(b"%%EOF\n"));
    }
}
