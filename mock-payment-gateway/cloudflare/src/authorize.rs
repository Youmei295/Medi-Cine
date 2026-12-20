use crate::{
    Error,
    protocol::{Fields, QUERY_FIELDS, REFUND_FIELDS, verify},
};

pub struct Authorized {
    pub fields: Fields,
    pub scenario: Option<String>,
    pub delay: Option<String>,
}

pub fn request(
    secret: &str,
    method: &str,
    path: &str,
    query: &str,
    body: &[u8],
) -> Result<Authorized, Error> {
    let mut query_fields = Fields::default();
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        if query_fields
            .0
            .insert(key.into_owned(), value.into_owned())
            .is_some()
        {
            return Err(Error::bad("Duplicate field"));
        }
    }
    let (fields, ordered, status_ref) = match method {
        "GET" => match path {
            "/checkout" | "/checkout/mobile" | "/checkout/status" => {
                (Fields(std::mem::take(&mut query_fields.0)), None, None)
            }
            _ if path.starts_with("/payments/") => (
                Fields(std::mem::take(&mut query_fields.0)),
                Some(QUERY_FIELDS),
                path.strip_prefix("/payments/"),
            ),
            _ => return Err(Error::status(404, "Not found")),
        },
        "POST" => (
            serde_json::from_slice::<Fields>(body)
                .map_err(|_| Error::bad("Invalid JSON or duplicate field"))?,
            (path == "/refunds").then_some(REFUND_FIELDS),
            None,
        ),
        _ => return Err(Error::status(405, "Method not allowed")),
    };
    let canonical = ordered.map_or_else(|| fields.canonical(), |names| fields.ordered(names));
    if !verify(secret, &canonical, fields.get("signature"))
        || status_ref.is_some_and(|reference| {
            let decoded = percent_encoding::percent_decode_str(reference)
                .decode_utf8()
                .ok();
            decoded.as_deref() != Some(fields.get("providerRef"))
                || fields.get("command") != "query-status"
        })
    {
        return Err(Error::status(401, "Invalid signature"));
    }
    if method == "POST"
        && !matches!(
            path,
            "/payments"
                | "/refunds"
                | "/webhook/payment"
                | "/replay"
                | "/events"
                | "/checkout/confirm"
        )
    {
        return Err(Error::status(404, "Not found"));
    }
    let session_route = matches!(
        path,
        "/checkout/mobile" | "/checkout/status" | "/checkout/confirm"
    );
    let session = fields.get("action") == "checkout-session";
    if session_route && !session {
        return Err(Error::status(401, "Invalid checkout session"));
    }
    if session && !session_route {
        return Err(Error::status(
            403,
            "Checkout session cannot access this action",
        ));
    }
    let reference = fields.get("providerRef");
    if reference.is_empty()
        || reference.len() > 255
        || !reference
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    {
        return Err(Error::bad("Invalid reference"));
    }
    Ok(Authorized {
        fields,
        scenario: query_fields.0.remove("scenario"),
        delay: query_fields.0.remove("delaySeconds"),
    })
}
