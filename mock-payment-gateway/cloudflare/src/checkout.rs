use crate::{
    Error,
    payment::{Payment, now_iso},
    protocol::{Fields, sign},
};
use qrcode::{Color, EcLevel, QrCode};
use serde_json::{Value, json};
use url::Url;

pub fn data(
    secret: &str,
    payment: &Payment,
    mobile: bool,
    origin: &Url,
    return_origins: &[String],
) -> Result<Value, Error> {
    let mut session = Fields(
        [
            ("accountId".into(), payment.account_id.clone()),
            ("providerRef".into(), payment.reference.clone()),
            ("action".into(), "checkout-session".into()),
            ("expiresAt".into(), payment.expires_at.clone()),
        ]
        .into(),
    );
    session
        .0
        .insert("signature".into(), sign(secret, &session.canonical()));
    let mut mobile_url = origin
        .join("/checkout/mobile")
        .expect("valid checkout origin");
    mobile_url.query_pairs_mut().extend_pairs(&session.0);
    let qr = if mobile {
        None
    } else {
        let code = QrCode::with_error_correction_level(mobile_url.as_str(), EcLevel::M)
            .map_err(|_| Error::bad("Checkout URL is too long"))?;
        let width = code.width();
        let mut path = String::new();
        for (index, _) in code
            .to_colors()
            .iter()
            .enumerate()
            .filter(|(_, color)| **color == Color::Dark)
        {
            use std::fmt::Write;
            write!(
                &mut path,
                "M{} {}h1v1h-1z",
                index % width + 4,
                index / width + 4
            )
            .unwrap();
        }
        Some(json!({ "width": width + 8, "path": path }))
    };
    Ok(json!({
        "session": session.0,
        "mobile": mobile,
        "mobileUrl": mobile_url.as_str(),
        "qr": qr,
        "returnOrigins": return_origins,
        "expiresAt": payment.expires_at,
        "serverTime": now_iso(),
        "amount": payment.amount,
        "providerRef": payment.reference,
    }))
}

pub fn render(template: &str, data: &Value) -> String {
    template.replace(
        "__GATEWAY_DATA__",
        &data.to_string().replace('<', "\\u003c"),
    )
}
