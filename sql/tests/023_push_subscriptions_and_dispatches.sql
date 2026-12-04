-- Expect: uq_push_subscriptions_active_endpoint and push_dispatches constraints (023_push_dispatch_and_uniqueness)
BEGIN;

DO $$
DECLARE
  u1_id BIGINT;
  u2_id BIGINT;
  sub1_id BIGINT;
  sub2_id BIGINT;
  notif_id BIGINT;
  disp_id BIGINT;
  rejected_active_ep boolean := false;
  rejected_delivered boolean := false;
  rejected_displayed boolean := false;
  rejected_dup_dispatch boolean := false;
  st TEXT;
BEGIN
  INSERT INTO users (email, password_hash, full_name, role)
  VALUES ('push.test.u1@example.com', 'hash', 'Push User One', 'CUSTOMER')
  RETURNING id INTO u1_id;

  INSERT INTO users (email, password_hash, full_name, role)
  VALUES ('push.test.u2@example.com', 'hash', 'Push User Two', 'CUSTOMER')
  RETURNING id INTO u2_id;

  -- 1. uq_push_subscriptions_active_endpoint rejects second active subscription on same endpoint
  INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
  VALUES (
    u1_id,
    'dev_u1_01',
    'https://fcm.googleapis.com/fcm/send/shared-endpoint-01',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'BBBBBBBBBBBBBBBB',
    TRUE
  )
  RETURNING id INTO sub1_id;

  BEGIN
    INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
    VALUES (
      u2_id,
      'dev_u2_01',
      'https://fcm.googleapis.com/fcm/send/shared-endpoint-01',
      'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      'DDDDDDDDDDDDDDDD',
      TRUE
    );
  EXCEPTION
    WHEN unique_violation THEN
      rejected_active_ep := true;
  END;
  IF NOT rejected_active_ep THEN
    RAISE EXCEPTION 'expected unique_violation on uq_push_subscriptions_active_endpoint';
  END IF;

  -- 2. Deactivating first subscription allows another user to register active subscription for same endpoint
  UPDATE push_subscriptions SET active = FALSE WHERE id = sub1_id;

  INSERT INTO push_subscriptions (user_id, device_id, endpoint, p256dh, auth, active)
  VALUES (
    u2_id,
    'dev_u2_01',
    'https://fcm.googleapis.com/fcm/send/shared-endpoint-01',
    'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
    'DDDDDDDDDDDDDDDD',
    TRUE
  )
  RETURNING id INTO sub2_id;

  -- 3. push_dispatches rejects DELIVERED / DISPLAYED, enforces uq_push_dispatches_notif_sub, accepts valid statuses
  INSERT INTO notifications (user_id, type, title, summary, details, related_type, related_id)
  VALUES (u2_id, 'PROMOTION', 'Promo', 'Summary', 'Details', 'PROMOTION', 1)
  RETURNING id INTO notif_id;

  BEGIN
    INSERT INTO push_dispatches (notification_id, subscription_id, status)
    VALUES (notif_id, sub2_id, 'DELIVERED');
  EXCEPTION
    WHEN check_violation THEN
      rejected_delivered := true;
  END;
  IF NOT rejected_delivered THEN
    RAISE EXCEPTION 'expected check_violation for push_dispatches status DELIVERED';
  END IF;

  BEGIN
    INSERT INTO push_dispatches (notification_id, subscription_id, status)
    VALUES (notif_id, sub2_id, 'DISPLAYED');
  EXCEPTION
    WHEN check_violation THEN
      rejected_displayed := true;
  END;
  IF NOT rejected_displayed THEN
    RAISE EXCEPTION 'expected check_violation for push_dispatches status DISPLAYED';
  END IF;

  INSERT INTO push_dispatches (notification_id, subscription_id, status)
  VALUES (notif_id, sub2_id, 'QUEUED')
  RETURNING id INTO disp_id;

  BEGIN
    INSERT INTO push_dispatches (notification_id, subscription_id, status)
    VALUES (notif_id, sub2_id, 'QUEUED');
  EXCEPTION
    WHEN unique_violation THEN
      rejected_dup_dispatch := true;
  END;
  IF NOT rejected_dup_dispatch THEN
    RAISE EXCEPTION 'expected unique_violation on uq_push_dispatches_notif_sub';
  END IF;

  FOREACH st IN ARRAY ARRAY['QUEUED', 'SUBMITTED', 'RETRYING', 'FAILED', 'STALE_DEACTIVATED', 'SKIPPED'] LOOP
    UPDATE push_dispatches SET status = st WHERE id = disp_id;
  END LOOP;
END;
$$;

ROLLBACK;
