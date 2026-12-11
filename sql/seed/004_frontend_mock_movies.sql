-- Development catalogue from src/frontend/src/mocks/data/movies.json.
-- Public IDs are UUIDv5 of https://medi-cine.local/demo/catalogue/<mock ID>.
-- Scheduling and official rating review are separate from this seed.
-- The Bò Sữa Bay trailer is from Lotte Cinema. The other trailers are from CGV.
BEGIN;

-- Serialize with admin catalogue writes and concurrent seed runs.
SELECT pg_advisory_xact_lock(600709);

WITH mock_movies (
  public_id, title, description, duration_min, age_rating, release_date,
  poster_url, backdrop_url, trailer_url, supported_formats, status, genres
) AS (
  VALUES
    -- mv-001
    ('d9747e4a-e74e-54a8-892d-cf92806fad80'::uuid, 'Bò Sữa Bay',
     -- Synopsis source: https://www.bhdstar.vn/phim/bo-sua-bay
     'Ở một trang trại bò sữa vào thập niên 1990, Trâu dẫn đầu nhóm công nhân tìm cách đánh cắp công thức sữa có khả năng chữa lành và trẻ hóa. Kế hoạch trở nên rắc rối khi anh phải lòng người tạo ra công thức.',
     108, 'T18', DATE '2026-11-06',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6a02aa526fec2473705639.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/69f8681af3030272146599.webp',
     'https://www.youtube.com/watch?v=RanFyuYyxdQ', ARRAY['2D'], 'NOW_SHOWING', ARRAY['Hài', 'Hành động', 'Chính kịch']),
    -- mv-002
    ('74011e51-d598-5c82-8fdf-690551603fa1'::uuid, 'Godzilla Trừ Không',
     -- Synopsis source: https://gkids.com/2026/09/08/toho-and-gkids-reveal-new-trailer-for-godzilla-minus-zero/
     'Năm 1949, hai năm sau biến cố với Godzilla, gia đình Shikishima lại phải đối mặt với một thảm họa mới khi Nhật Bản vẫn đang gượng dậy.',
     135, 'T16', DATE '2026-11-06',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae01274eb942641793330.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6aab897d5dfb4137959568.webp',
     'https://www.youtube.com/watch?v=-HhqsE1gK38', ARRAY['2D', 'IMAX'], 'NOW_SHOWING', ARRAY['Hành động', 'Kinh dị', 'Khoa học viễn tưởng']),
    -- mv-003
    ('67b22f1c-c174-58f8-8d77-78bc20fa5cf2'::uuid, 'Ngày Con Còn Mẹ',
     -- Synopsis source: https://www.galaxycine.vn/dat-ve/ngay-con-con-me/
     'Mây lớn lên tin rằng mẹ chỉ thương anh trai. Một biến cố bất ngờ buộc cô nhìn lại những năm tháng trách mẹ mà chưa từng hiểu bà.',
     113, 'T16', DATE '2026-11-11',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ab5e93658a27029094751.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6af96292dedd6817696130.webp',
     'https://www.youtube.com/watch?v=gihuep9BNSg', ARRAY['2D'], 'NOW_SHOWING', ARRAY['Chính kịch', 'Gia đình']),
    -- mv-004
    ('6dd07f30-c5c8-5286-8b42-7a454b314fbf'::uuid, 'Ma Mút Con Vượt Kỷ Băng Hà',
     -- Synopsis source: https://www.galaxycine.vn/dat-ve/mother-for-a-little-mammoth/
     'Sau hàng nghìn năm ngủ vùi trong băng, voi ma mút con Fluffy tỉnh dậy và phát hiện mình đã lạc đàn. Cậu cùng Puffin, một chú hải âu cổ rụt mê rap, lên đường đến châu Phi tìm mẹ.',
     90, 'P', DATE '2026-11-20',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af68947de46e227940408.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6ae8c555da365877723687.webp',
     'https://www.youtube.com/watch?v=wmWxobzatPw', ARRAY['2D', '3D'], 'NOW_SHOWING', ARRAY['Hoạt hình', 'Phiêu lưu', 'Gia đình']),
    -- mv-005
    ('39414d1f-608a-5e00-a5b1-8e98513cde75'::uuid, 'Ebenezer Phép Màu Đêm Giáng Sinh',
     -- Synopsis source: https://www.bhdstar.vn/phim/ebenezer-phep-mau-dem-giang-sinh
     'Một phiên bản mới của câu chuyện Giáng sinh kinh điển về ông Scrooge keo kiệt, do Johnny Depp thủ vai.',
     116, 'T13', DATE '2026-11-13',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad5787b94836043712512.webp',
     '/backdrops/mv-005.jpg',
     'https://www.youtube.com/watch?v=PiaHewTuzSk', ARRAY['2D'], 'NOW_SHOWING', ARRAY['Hài', 'Giả tưởng']),
    -- mv-006
    ('6307356b-24c5-5ee4-b261-b66e4d3779d0'::uuid, 'Đấu Trường Sinh Tử: Bình Minh Ngày Chiêu Quân',
     -- Synopsis source: https://investors.lionsgate.com/news-events/news/news-details/2024/LIONSGATE-TO-ADAPT-SUZANNE-COLLINSS-NEWLY-ANNOUNCED-HUNGER-GAMES-NOVEL-SUNRISE-ON-THE-REAPING-INTO-MAJOR-MOTION-PICTURE/
     'Trở lại Panem 24 năm trước phần phim đầu tiên, vào buổi sáng của Lễ Chiêu Quân lần thứ 50.',
     158, 'T16', DATE '2026-11-20',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad8c22a41845876026638.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6ad8c22a586da274285460.webp',
     'https://www.youtube.com/watch?v=Eo4L4HKKHKU', ARRAY['2D', 'IMAX'], 'NOW_SHOWING', ARRAY['Hành động', 'Phiêu lưu', 'Khoa học viễn tưởng']),
    -- mv-007
    ('ce5286db-dadc-579e-b1b3-47035af1b095'::uuid, 'Trại Giam Hạnh Phúc',
     -- Synopsis source: https://www.galaxycine.vn/dat-ve/trai-giam-hanh-phuc/
     'Thầy giáo Phúc phải vào tù sau khi gây án mạng trong lúc cố cứu em gái. Giữa cuộc sống khắc nghiệt sau song sắt, lòng tốt của anh dần thay đổi các bạn tù và người quản giáo nghiêm khắc. Bên ngoài, em gái Phúc phải tự xoay xở khi vắng anh.',
     127, 'T16', DATE '2026-11-20',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae026a107a35012820940.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6a3cadd2a7e90538037741.webp',
     'https://www.youtube.com/watch?v=4ijqx0q6aLY', ARRAY['2D'], 'NOW_SHOWING', ARRAY['Hài', 'Chính kịch', 'Gia đình']),
    -- mv-008
    ('e1243b8d-2af7-5101-9e58-85615084ab24'::uuid, 'Thòng Lọng Ma: Quỷ Cái Đòi Mạng',
     -- Synopsis source: https://www.galaxycine.vn/dat-ve/the-rope-curse-4-kuntilanak/
     'Một buổi trừ tà phát trực tiếp đánh thức nữ quỷ Kuntilanak, kéo theo chuỗi cái chết bí ẩn từ Indonesia sang Đài Loan.',
     105, 'T18', DATE '2026-11-13',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6aeeb17430a81693272376.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6ae9538659dcd348995400.webp',
     'https://www.youtube.com/watch?v=f3cerkvG0-A', ARRAY['2D'], 'NOW_SHOWING', ARRAY['Bí ẩn', 'Giật gân', 'Kinh dị']),
    -- mv-009
    ('71d3b380-7370-53e3-9d3a-2d66c01e5904'::uuid, 'Mẹ Mìn: Giao Kèo Với Quỷ',
     -- Synopsis source: https://www.bhdstar.vn/phim/me-min
     'Mẹ Mìn có thể biến mọi điều ước thành sự thật, nhưng không điều ước nào đến mà không kèm điều kiện.',
     113, 'T18', DATE '2026-11-27',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af6934dc35b3533630992.webp',
     'https://cdn.moveek.com/storage/media/cache/large_2x/6af2a982030dd262148393.webp',
     'https://www.youtube.com/watch?v=XBKp2AWzqNY', ARRAY['2D'], 'COMING_SOON', ARRAY['Chính kịch', 'Bí ẩn']),
    -- mv-010
    ('eed1a567-9bc3-5773-854f-4cf5fa9f383a'::uuid, 'Dune: Hành Tinh Cát – Phần Ba',
     -- Synopsis source: https://www.dunemovie.com/trailer/
     'Gần hai mươi năm sau khi lên ngôi, Hoàng đế Paul Atreides phải đối mặt với hậu quả từ chính sự cai trị của mình.',
     150, 'Chưa phân loại', DATE '2026-12-18',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad79cab9f6a9087760333.webp',
     'https://cdn.moveek.com/storage/media/cache/large/686f5156b798c522310613.webp',
     'https://www.youtube.com/watch?v=CrDDatdCtUk', ARRAY['2D', 'IMAX'], 'COMING_SOON', ARRAY['Phiêu lưu', 'Khoa học viễn tưởng']),
    -- mv-011
    ('31c8deca-29ad-5c51-906b-bffb1bc1e481'::uuid, 'Avengers: Ngày Tận Thế',
     -- Synopsis source: https://movies.disney.com/avengers-doomsday
     'Những người hùng từ ba vũ trụ bị cuốn vào một cuộc đối đầu chết người và phải đối mặt với mối đe dọa chưa từng có.',
     150, 'Chưa phân loại', DATE '2026-12-18',
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6a69a89e371b8969325855.webp',
     'https://cdn.moveek.com/storage/media/cache/large/694b547fccae7325649689.webp',
     'https://www.youtube.com/watch?v=tDqojSXzM8s', ARRAY['2D', '3D', 'IMAX'], 'COMING_SOON', ARRAY['Hành động', 'Phiêu lưu', 'Khoa học viễn tưởng']),
    -- mv-012
    ('953eeb70-91c9-54bb-b52d-7f6778ed7d67'::uuid, 'Thiên Đường Tăm Tối',
     -- Synopsis source: https://www.galaxycine.vn/dat-ve/paradise-lost/
     'Sau khi mất con trai Sun-woo, So-young tìm thấy sự an ủi ở phiên bản AI của cậu. Khi Sun-woo bất ngờ trở về, cô phải lựa chọn giữa người con đã đổi khác và hình bóng quen thuộc do công nghệ tạo ra.',
     100, 'T18', NULL,
     'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad5860d0b48a220037851.webp',
     'https://cdn.moveek.com/storage/media/cache/large/6ac85b584320a097842323.webp',
     'https://www.youtube.com/watch?v=Ut4iV_ttQB4', ARRAY['2D'], 'INACTIVE', ARRAY['Chính kịch', 'Giật gân', 'Khoa học viễn tưởng'])
),
previous_synopses (public_id, descriptions) AS (
  VALUES
    ('d9747e4a-e74e-54a8-892d-cf92806fad80'::uuid, ARRAY['Một nông dân nghèo nhận việc đánh cắp công thức sữa bí mật của trang trại để cứu gia đình, rồi lại phải lòng chính cô gái đã tạo ra công thức ấy.']),
    ('74011e51-d598-5c82-8fdf-690551603fa1'::uuid, ARRAY['Hai năm sau chiến tranh, nước Nhật vừa gượng dậy thì một mối đe doạ mới xuất hiện, đẩy mọi hy vọng về lại dưới con số không.']),
    ('6dd07f30-c5c8-5286-8b42-7a454b314fbf'::uuid, ARRAY['Chú voi ma mút Fluffy tỉnh dậy sau hàng nghìn năm ngủ đông và cùng một chú gà con mê rap lên đường sang châu Phi tìm mẹ.']),
    ('ce5286db-dadc-579e-b1b3-47035af1b095'::uuid, ARRAY['Một thầy giáo hiền lành vào tù vì bảo vệ em gái. Lòng tốt của anh dần cảm hoá bạn tù và cả người quản giáo nguyên tắc.', 'Thầy giáo Võ Hồng Phúc vào tù sau khi vô ý gây chết người. Trong những ngày thụ án khắc nghiệt, lòng tốt của anh dần thay đổi các bạn tù và người quản giáo nghiêm khắc. Một biến cố của em gái khiến Phúc càng mong sớm trở về.']),
    ('31c8deca-29ad-5c51-906b-bffb1bc1e481'::uuid, ARRAY['Các siêu anh hùng còn lại bắt tay với Fantastic Four để chống lại Victor Von Doom.']),
    ('953eeb70-91c9-54bb-b52d-7f6778ed7d67'::uuid, ARRAY['Dữ liệu thử: phim INACTIVE không được hiện trong danh mục của khách.'])
),
-- Refresh known fixture values and preserve independently edited metadata.
updated_movies AS (
  UPDATE movies AS existing
  SET trailer_url = COALESCE(existing.trailer_url, fixture.trailer_url),
      description = CASE
        WHEN existing.description = ANY(previous.descriptions) THEN fixture.description
        ELSE existing.description
      END,
      version = existing.version + 1
  FROM mock_movies fixture
  LEFT JOIN previous_synopses previous USING (public_id)
  WHERE existing.public_id = fixture.public_id
    AND (
      (existing.trailer_url IS NULL AND fixture.trailer_url IS NOT NULL)
      OR existing.description = ANY(previous.descriptions)
    )
),
inserted_movies AS (
  INSERT INTO movies (
    public_id, title, description, duration_min, age_rating, release_date,
    poster_url, backdrop_url, trailer_url, supported_formats, status
  )
  SELECT fixture.public_id, fixture.title, fixture.description, fixture.duration_min,
         fixture.age_rating, fixture.release_date, fixture.poster_url, fixture.backdrop_url,
         fixture.trailer_url, fixture.supported_formats::VARCHAR(10)[], fixture.status
  FROM mock_movies fixture
  WHERE NOT EXISTS (
    SELECT 1 FROM movies existing
    WHERE lower(regexp_replace(btrim(existing.title), '\s+', ' ', 'g'))
        = lower(regexp_replace(btrim(fixture.title), '\s+', ' ', 'g'))
  )
  ON CONFLICT DO NOTHING
  RETURNING id, public_id
),
movie_genre_names AS (
  SELECT inserted.id AS movie_id, genre.name
  FROM inserted_movies inserted
  JOIN mock_movies fixture USING (public_id)
  CROSS JOIN LATERAL unnest(fixture.genres) AS genre(name)
),
inserted_genres AS (
  INSERT INTO genres (name)
  SELECT DISTINCT name FROM movie_genre_names
  ON CONFLICT (name) DO NOTHING
  RETURNING id, name
),
resolved_genres AS (
  SELECT id, name FROM genres
  UNION ALL
  SELECT id, name FROM inserted_genres
)
INSERT INTO movie_genres (movie_id, genre_id)
SELECT names.movie_id, genre.id
FROM movie_genre_names names
JOIN resolved_genres genre USING (name)
ON CONFLICT DO NOTHING;

COMMIT;
