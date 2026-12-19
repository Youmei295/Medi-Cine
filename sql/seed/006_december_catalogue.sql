-- Demo catalogue of December 2026: 29 more movies, credits for the movies of 004, and the three
-- movies 004 still lists as coming soon that have opened since.
-- Facts (length, rating, release date, credits, trailer) and image links: moveek.com, read on 18/12/2026,
-- course demo only. Synopses are our own wording. The length of Jumanji comes from flicks.co.nz,
-- and The Nightmare Before Christmas from themoviedb.org. The wide pictures of Đơn Hàng Ma Ám and Người Một Nhà: themoviedb.org.
-- A NULL length means it is not announced yet; "Chưa phân loại" means no rating is published yet.
-- Safe to run again: existing movies are never overwritten once somebody has edited them.
BEGIN;
SELECT pg_advisory_xact_lock(600709);

-- Opened since 004 was written. Each row applies only while the movie still has its 004 values.
WITH opened (public_id, old_title, old_minutes, old_date, title, minutes, rating, released, poster, backdrop) AS (VALUES
  ('71d3b380-7370-53e3-9d3a-2d66c01e5904'::uuid, 'Mẹ Mìn: Giao Kèo Với Quỷ', 113, DATE '2026-11-27',
   'Mẹ Mìn: Giao Kèo Với Quỷ', 113, 'T18', DATE '2026-12-02',
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0ce2ebc76d1606601122.webp', 'https://cdn.moveek.com/storage/media/cache/large_2x/6b0ce2f74ee3d109946826.webp'),
  ('eed1a567-9bc3-5773-854f-4cf5fa9f383a'::uuid, 'Dune: Hành Tinh Cát – Phần Ba', 150, DATE '2026-12-18',
   'Dune 3: Hành Tinh Cát', 151, 'T16', DATE '2026-12-18',
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0cfab958e91251806298.webp', NULL),
  ('31c8deca-29ad-5c51-906b-bffb1bc1e481'::uuid, 'Avengers: Ngày Tận Thế', 150, DATE '2026-12-18',
   'Avengers: Ngày Tận Thế', 152, 'T13', DATE '2026-12-18',
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0d006955c37029794907.webp', 'https://cdn.moveek.com/storage/media/cache/large_2x/6b1a7a1a6ebdb270870059.webp')
), updated AS (
  UPDATE movies m
  SET title = o.title, duration_min = o.minutes, age_rating = o.rating, release_date = o.released,
      poster_url = o.poster, backdrop_url = COALESCE(o.backdrop, m.backdrop_url),
      status = 'NOW_SHOWING', version = m.version + 1
  FROM opened o
  WHERE m.public_id = o.public_id AND m.status = 'COMING_SOON' AND m.title = o.old_title
    AND m.duration_min = o.old_minutes AND m.release_date = o.old_date
  RETURNING m.id, m.duration_min
)
-- Same rule as updateMovie: shows that have not started end with the new length.
UPDATE showtimes s
SET end_time = s.start_time + make_interval(mins => u.duration_min),
    occupied_until = s.start_time + make_interval(mins => u.duration_min + s.cleaning_minutes),
    version = s.version + 1
FROM updated u
WHERE s.movie_id = u.id AND s.status IN ('DRAFT', 'ACTIVE') AND s.start_time > now()
  AND s.end_time <> s.start_time + make_interval(mins => u.duration_min);

UPDATE movies m
SET directors = c.directors, cast_members = c.cast_members
FROM (VALUES
  ('d9747e4a-e74e-54a8-892d-cf92806fad80'::uuid, ARRAY['Nguyễn Phạm Thành Đạt'], ARRAY['Nguyễn Hùng', 'Tiểu Vy', 'Ngọc Xuân', 'Võ Điền Gia Huy', 'Lãnh Thanh']),
  ('74011e51-d598-5c82-8fdf-690551603fa1'::uuid, ARRAY['Takashi Yamazaki'], ARRAY['Ryûnosuke Kamiki', 'Minami Hamabe', 'Yuki Yamada', 'Kuranosuke Sasaki', 'Jun Kunimura']),
  ('67b22f1c-c174-58f8-8d77-78bc20fa5cf2'::uuid, ARRAY['Vũ Ngọc Đãng'], ARRAY['Phương Anh Đào', 'Hồng Đào', 'Ma Ran Đô', 'Nguyên Thảo', 'Trần Huy Anh']),
  ('6dd07f30-c5c8-5286-8b42-7a454b314fbf'::uuid, ARRAY['Alexander Voitinsky'], ARRAY['Vadim Galygin', 'Pelageya Khanova', 'Aleksandr Revva', 'Daniil Prytkov', 'Yana Churikova']),
  ('39414d1f-608a-5e00-a5b1-8e98513cde75'::uuid, ARRAY['Ti West'], ARRAY['Johnny Depp', 'Rupert Grint', 'Daisy Ridley', 'Andrea Riseborough', 'Tramell Tillman']),
  ('6307356b-24c5-5ee4-b261-b66e4d3779d0'::uuid, ARRAY['Francis Lawrence'], ARRAY['Joseph Zada', 'Ralph Fiennes', 'Jesse Plemons', 'Mckenna Grace', 'Whitney Peak']),
  ('ce5286db-dadc-579e-b1b3-47035af1b095'::uuid, ARRAY['Nhật Trung (Trung Lùn)'], ARRAY['Tuấn Trần', 'Ma Ran Đô', 'Lương Thế Thành', 'Khuyến Dương', 'Sally Hồng Anh']),
  ('e1243b8d-2af7-5101-9e58-85615084ab24'::uuid, ARRAY['Liao Shih-han'], ARRAY['Bor Jeng Chen', 'Hsu An-chih', 'Vera Chen', 'Hangee Liu', 'Hu Yu-heng']),
  ('71d3b380-7370-53e3-9d3a-2d66c01e5904'::uuid, ARRAY['Jack Carry On'], ARRAY['Minh Hằng', 'Nhật Kim Anh', 'Rima Thanh Vy', 'Khương Lê', 'Phát La']),
  ('eed1a567-9bc3-5773-854f-4cf5fa9f383a'::uuid, ARRAY['Denis Villeneuve'], ARRAY['Timothée Chalamet', 'Zendaya', 'Jason Momoa', 'Florence Pugh', 'Rebecca Ferguson']),
  ('31c8deca-29ad-5c51-906b-bffb1bc1e481'::uuid, ARRAY['Joe Russo', 'Anthony Russo'], ARRAY['Robert Downey Jr.', 'Chris Evans', 'Chris Hemsworth', 'Pedro Pascal', 'Paul Rudd']),
  ('953eeb70-91c9-54bb-b52d-7f6778ed7d67'::uuid, ARRAY['Yeon Sang-ho'], ARRAY['Kim Hyun-joo', 'Bae Hyun-sung', 'Kim Jong-tae', 'Lee Hyun-kyun', 'Koo Kyo-hwan'])
) AS c(public_id, directors, cast_members)
WHERE m.public_id = c.public_id AND m.directors = '{}' AND m.cast_members = '{}';

CREATE TEMP TABLE demo_movies (
  public_id uuid, title text, description text, duration_min integer, age_rating text, release_date date,
  status text, supported_formats varchar(10)[], poster_url text, backdrop_url text, trailer_url text,
  directors varchar(120)[], cast_members varchar(120)[], genres text[]
) ON COMMIT DROP;

INSERT INTO demo_movies VALUES
  -- https://moveek.com/phim/con-mat-thu-ba/
  ('4a642660-638c-586a-9192-c04cf3880769', 'Con Mắt Thứ Ba',
   'Nữ dẫn chương trình podcast tâm linh nhận ra những chuyện ma mình kể đang dẫn lối cho một kẻ sát nhân cuồng tín. Muốn chặn hắn, cô phải tìm lại người bạn từng nhìn thấy hồn ma.',
   124, 'T18', '2026-12-04', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af6953361f47629876283.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6af695333f173560851495.webp',
   'https://www.youtube.com/watch?v=Fuwmb0aSQpQ',
   ARRAY['Hàm Trần'], ARRAY['Quang Tuấn', 'Minh Anh', 'Ngọc Phước', 'Trần Nghĩa', 'Ba Tây'],
   ARRAY['Kinh dị']),
  -- https://moveek.com/phim/paket-santet-don-hang-ma-am/
  ('d380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e', 'Đơn Hàng Ma Ám',
   'Những kiện hàng không người gửi lần lượt đến tay một nhóm sinh viên. Ai mở ra cũng gặp tai ương, và món hàng tiếp theo đang trên đường tới.',
   98, 'T18', '2026-12-11', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0cff8e2f0ad354250410.webp',
   'https://image.tmdb.org/t/p/w1920_and_h1080_multi_faces/dWyyp8S4vBXEsSujLyfEznY10bC.jpg',
   'https://www.youtube.com/watch?v=WSAtpsP7DFg',
   ARRAY['Dinna Jasanti'], ARRAY['Fatih Unru', 'Yasamin Jasem', 'Gabriella Ekaputri', 'Fadly Faisal', 'Fiki Naki'],
   ARRAY['Bí ẩn', 'Giật gân', 'Kinh dị']),
  -- https://moveek.com/phim/khoi-nguyen-giang-sinh/
  ('672f9d17-ab5d-5364-860f-a8d2ab02e7bd', 'Khởi Nguyên Giáng Sinh',
   'Vua Hê-rô-đê ra lệnh truy sát trẻ nhỏ tại Bê-lem. Ma-ri-a và Giu-se đưa Hài Nhi chạy trốn qua một vùng đất đầy quân lính, chỉ có đức tin làm chỗ dựa.',
   115, 'T16', '2026-12-11', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0ce3ca8ea07492712665.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b0ce35a39e62158270703.webp',
   'https://www.youtube.com/watch?v=rbzghQ97J9U',
   ARRAY['Alejandro Monteverde'], ARRAY['Deva Cassel', 'Jamie Ward', 'Jim Caviezel', 'Sam Worthington', 'Ben Mendelsohn'],
   ARRAY['Chính kịch', 'Giật gân']),
  -- https://moveek.com/phim/pororo-giai-cuu-lau-dai-banh-keo/
  ('46417ad3-1681-53e6-b33f-d67626590ab5', 'Pororo: Giải Cứu Lâu Đài Bánh Kẹo',
   'Pororo và các bạn lạc vào vương quốc làm bằng bánh kẹo đúng mùa Giáng sinh. Cả nhóm cùng nhau giải cứu lâu đài trước khi ngày lễ bị lỡ mất.',
   67, 'P', '2026-12-11', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0ce9808dd26519264215.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b0ce66a79003190630514.webp',
   'https://www.youtube.com/watch?v=q_BVzkiv7Wg',
   ARRAY['Cheon Yu-rim'], ARRAY['Lee Sun', 'Lee Mi-ja', 'Kim Hyeon-ji', 'Hong So-young', 'Jung Mi-sook'],
   ARRAY['Phiêu lưu', 'Hoạt hình', 'Gia đình', 'Giả tưởng']),
  -- https://moveek.com/phim/bat-ca-ba-tay/
  ('8af245d0-1eab-503b-af5b-a437f4176294', 'Bắt Cá Ba Tay',
   'Yên đi cầu duyên, và lời cầu linh nghiệm quá mức: cả ba người yêu cũ cùng lúc muốn quay lại với cô.',
   119, 'T16', '2026-12-04', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0cfbe1b5495225279426.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6af6946893bc8184438338.webp',
   'https://www.youtube.com/watch?v=CxpE_uD2JfE',
   ARRAY['Như Trang'], ARRAY['Steven Nguyễn', 'Ngô Kiến Huy', 'Thúy Ngân', 'Otis', 'Nhật Trung (Trung Lùn)'],
   ARRAY['Lãng mạn', 'Chính kịch']),
  -- https://www.themoviedb.org/movie/9479 (a 1993 film, shown again for Christmas)
  ('7ec978d8-fa65-516f-b259-aef10e71e87b', 'Đêm Kinh Hoàng Trước Giáng Sinh',
   'Chán những đêm Halloween giống hệt nhau, vua bí ngô Jack Skellington lạc vào Thị trấn Giáng Sinh và quyết định năm nay tự mình thay ông già Noel đi phát quà.',
   76, 'Chưa phân loại', '2026-12-11', 'NOW_SHOWING', ARRAY['2D'],
   'https://image.tmdb.org/t/p/w780/oQffRNjK8e19rF7xVYEN8ew0j7b.jpg',
   'https://image.tmdb.org/t/p/w1920_and_h1080_bestv2/xWT5F1DNxciNLEMXRl49iq8zvN7.jpg',
   'https://www.youtube.com/watch?v=wr6N_hZyBCk',
   ARRAY['Henry Selick'], ARRAY['Danny Elfman', 'Chris Sarandon', 'Catherine O''Hara'],
   ARRAY['Hoạt hình', 'Giả tưởng', 'Gia đình']),
  -- https://moveek.com/phim/ba-chua-tuyet/
  ('0c4220bb-ec7e-5194-85e4-1043333895e7', 'Bà Chúa Tuyết',
   'Kai bị Bà Chúa Tuyết đưa về phương Bắc. Cô bạn Gerda một mình băng qua xứ lạnh để phá lời nguyền và đưa cậu về nhà.',
   85, 'P', NULL, 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b163fbb9dd97291968284.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b163f797ece3536776016.webp',
   'https://www.youtube.com/watch?v=r7rHvrgrNkk',
   ARRAY['Bente Lohne'], ARRAY['Mads Mikkelsen', 'Reyna Amaya', 'Jennifer Lynn Wilson', 'RJ Navarra Balde', 'Charlie Bauer'],
   ARRAY['Phiêu lưu', 'Hoạt hình', 'Gia đình', 'Giả tưởng']),
  -- https://moveek.com/phim/nguoi-mot-nha/
  ('02f18da6-45ef-55a1-b636-af968703dd9f', 'Người Một Nhà',
   'Con gái bị bắt nạt ở trường rồi lại bị nghi giết bạn thân. Ông bố đơn thân Jung-gu tự đi tìm sự thật và chạm vào một bí mật cũ của gia đình.',
   110, 'T16', '2026-12-11', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6afa849aec5d6482335432.webp',
   'https://image.tmdb.org/t/p/w1920_and_h1080_multi_faces/bJZIsxMa3Bk5RvkseyKrvjrQYxr.jpg',
   'https://www.youtube.com/watch?v=HFHxucHJMWg',
   ARRAY['Lee Ji-Won'], ARRAY['Ryu Seung-ryong', 'Ha Ji-Won', 'Kim Si-a', 'Kim Hae-sook', 'Kim Sun-young'],
   ARRAY['Chính kịch', 'Tội phạm']),
  -- https://moveek.com/phim/look-back-lieu-ta-co-dam-nhin-lai-2026/
  ('22276d57-0f4b-5f66-aef7-9f8dcb16954d', 'Look Back: Liệu Ta Có Dám Nhìn Lại',
   'Fujino được cả lớp yêu mến, Kyomoto hiếm khi ra khỏi phòng. Niềm say mê vẽ manga biến hai cô gái từ đối thủ thành bạn đồng hành.',
   100, 'T13', '2026-12-04', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b01944421ee3522817115.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b01934ed00b2460755915.webp',
   'https://www.youtube.com/watch?v=0qQr5-w7KsI',
   ARRAY['Hirokazu Kore-eda'], ARRAY['Natsuki Deguchi', 'Aju Makita', 'Fuuri Nanase', 'Rokka Okada', 'Masaki Suda'],
   ARRAY['Chính kịch']),
  -- https://moveek.com/phim/hexed-the-gioi-phep-thuat/
  ('79d26e8a-fdcd-5fcf-8a65-aa2590e20b4e', 'Hexed: Thế Giới Phép Thuật',
   'Billie luôn thấy mình lạc lõng, cho tới ngày cô phát hiện mình có phép thuật và cả một thế giới đang chờ phía sau.',
   110, 'P', '2026-11-27', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6afd46c600219800222542.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6ad57e5b1c060778114777.webp',
   'https://www.youtube.com/watch?v=WtnehWPlR-I',
   ARRAY['Jason Hand', 'Fawn Veerasunthorn'], ARRAY['Hailee Steinfeld', 'Rashida Jones', 'Jodie Foster', 'Walton Goggins', 'Tracey Ullman'],
   ARRAY['Hài', 'Phiêu lưu', 'Hoạt hình', 'Gia đình', 'Giả tưởng']),
  -- https://moveek.com/phim/wildwood-loi-tien-tri-cua-khu-rung/
  ('b82a1828-f3ad-5362-a325-f355fda591ec', 'Wildwood: Lời Tiên Tri Của Khu Rừng',
   'Đàn quạ bắt em trai của Prue vào khu rừng Wildwood. Cô cùng bạn học Curtis bước vào nơi muông thú biết nói và một thế lực cũ đang thức dậy.',
   132, 'Chưa phân loại', '2026-12-04', 'NOW_SHOWING', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0cff597dba3149751122.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b0cfec83e7d7036164442.webp',
   'https://www.youtube.com/watch?v=lWmsmtTJdls',
   ARRAY['Travis Knight'], ARRAY['Peyton Elizabeth Lee', 'Jacob Tremblay', 'Carey Mulligan', 'Mahershala Ali', 'Richard E. Grant'],
   ARRAY['Phiêu lưu', 'Hoạt hình', 'Giả tưởng']),
  -- https://moveek.com/phim/the-angry-birds-movie-3/
  ('a85a29a8-6f7e-5fc9-959a-4758b732930c', 'Angry Birds 3',
   'Red vừa tập làm cha vừa phải cứu thế giới, đúng vào kỳ nghỉ lễ.',
   98, 'P', '2027-01-01', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0cfa4d89543384139215.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6a5dc145331fa663259122.webp',
   'https://www.youtube.com/watch?v=gOQeu1NoJKE',
   ARRAY['John Rice'], ARRAY['Jason Sudeikis', 'Josh Gad', 'Rachel Bloom', 'Danny McBride', 'Emma Myers'],
   ARRAY['Hài', 'Hoạt hình', 'Gia đình']),
  -- https://moveek.com/phim/huyet-thong/
  ('79ed071b-739d-57f6-900e-ddd6c2427918', 'Huyết Thống',
   'Một bác sĩ chỉ tin y học và một thầy pháp tin nhân quả phải bắt tay nhau để cứu một bé gái bị vong theo.',
   106, 'T18', '2026-12-25', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b18d2a270f31290574113.webp',
   NULL,
   'https://www.youtube.com/watch?v=3rz2sO8NRv0',
   ARRAY[]::varchar[], ARRAY['Quang Tuấn', 'Quách Ngọc Ngoan'],
   ARRAY['Kinh dị']),
  -- https://moveek.com/phim/jumanji-the-gioi-dao-chieu/
  ('a2bbfa43-2622-5e5e-a3bf-1617f646894e', 'Jumanji: Thế Giới Đảo Chiều',
   'Lần này trò chơi không kéo người chơi vào trong nữa. Jumanji tràn ra đời thật, và nhóm bạn phải chơi ván cuối giữa thành phố của mình.',
   121, 'Chưa phân loại', '2026-12-25', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad7217f60ace863993305.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6ad721541769a250956944.webp',
   'https://www.youtube.com/watch?v=lfj8XztkIXA',
   ARRAY['Jake Kasdan'], ARRAY['Dwayne Johnson', 'Kevin Hart', 'Jack Black', 'Karen Gillan', 'Awkwafina'],
   ARRAY['Hài', 'Phiêu lưu', 'Giả tưởng']),
  -- https://moveek.com/phim/muong-thu-banh-quy/
  ('78e6f676-4c16-5665-8c46-c813b29337aa', 'Muông Thú Bánh Quy',
   'Nhóm thú bánh quy lên đường cứu chú ngựa có cánh Pegasus và học cách làm một gia đình.',
   90, 'P', '2026-12-25', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b1a72fdc8702137999117.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b0e42f3aa7f6199685820.webp',
   'https://www.youtube.com/watch?v=CH0tZDBExcw',
   ARRAY['Hitoshi Takekiyo'], ARRAY['Genta Matsuda', 'Kenshi Okada', 'Akari Takaishi', 'Shingo Fujimori', 'Shouta Aoi'],
   ARRAY['Hoạt hình']),
  -- https://moveek.com/phim/nguoi-me-xau/
  ('229fee97-a5d4-5c79-9d9e-632bd3e1d025', 'Người Mẹ Xấu',
   'Người con muốn hoàn lương, nhưng món nợ cũ của mẹ kéo anh trở lại cuộc chiến dữ dội nhất đời mình.',
   NULL, 'Chưa phân loại', '2026-12-31', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b0fa21451449749700835.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6af554481c6a0618700258.webp',
   'https://www.youtube.com/watch?v=1lNjAEVh1eQ',
   ARRAY['Hoàng Tuấn Cường'], ARRAY['Hồng Đào', 'Steven Nguyễn', 'Doãn Quốc Đam'],
   ARRAY['Hành động', 'Chính kịch']),
  -- https://moveek.com/phim/tren-con-duong-moi/
  ('f1c99ad7-ccb6-5ab7-9164-e70eca588eee', 'Trên Con Đường Mới',
   'Trung muốn bỏ lại quá khứ, nhưng tiền bạc, tội phạm và gia đình đều chưa chịu buông anh ra.',
   NULL, 'T18', '2027-01-01', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b1f779d480eb326303102.webp',
   NULL,
   'https://www.youtube.com/watch?v=fJ567WYmFsM',
   ARRAY['Trần Bảo Sơn'], ARRAY['Trần Bảo Sơn', 'Juliet Bảo Ngọc', 'Doãn Quốc Đam', 'Huỳnh Kiến An'],
   ARRAY['Lãng mạn', 'Hành động']),
  -- https://moveek.com/phim/doc-phu/
  ('f7b4c252-bb61-54da-a0bd-bd376de657d9', 'Độc Phụ',
   'Bà Woranart trở về sau năm mươi năm mất tích mà không già đi chút nào. Cùng về với bà là lời nguyền gia đình đã cố quên.',
   128, 'Chưa phân loại', '2027-01-01', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b22320f695db173288401.webp',
   NULL,
   'https://www.youtube.com/watch?v=sejNoY-1BWc',
   ARRAY['Banjong Pisanthanakun'], ARRAY['Davika Hoorne', 'Thitiya Jirapornsilp', 'Sinjai Plengpanit', 'Warattaya Nilkuha', 'Trin Settachoke'],
   ARRAY['Bí ẩn', 'Kinh dị']),
  -- https://moveek.com/phim/vien-dan-cuoi-cung/
  ('ca976e4f-21f1-5a89-99cc-384276f048df', 'Viên Đạn Cuối Cùng',
   'Lấy cảm hứng từ xạ thủ Hoàng Xuân Vinh: nhiều lần hụt bước ở phát bắn quyết định, anh vẫn trở lại vạch bắn.',
   NULL, 'Chưa phân loại', '2027-01-08', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b22322783f76881991793.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6afa82408464f288245726.webp',
   'https://www.youtube.com/watch?v=PkV8LHT1acU',
   ARRAY['Đinh Tuấn Vũ'], ARRAY['Nhan Phúc Vinh'],
   ARRAY['Chính kịch']),
  -- https://moveek.com/phim/conan-vu-an-mang-so-30/
  ('dd64314a-7eb7-555a-a963-0b94eeff106f', 'Conan: Vụ Án Mạng Số 30',
   'Chuyến tham quan nhà máy in tiền ở Nagano của Conan và các bạn biến thành một vụ án, ngay trước ngày phát hành tiền mới.',
   93, 'T13', '2027-01-08', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b2370e61d7e6849242830.webp',
   NULL,
   'https://www.youtube.com/watch?v=VHAhsqy89ic',
   ARRAY['Nobuharu Kamanaka'], ARRAY['Minami Takayama', 'Akemi Okamura', 'Kappei Yamaguchi', 'Rikiya Koyama', 'Elaiza Ikeda'],
   ARRAY['Hành động', 'Bí ẩn', 'Hoạt hình', 'Tội phạm']),
  -- https://moveek.com/phim/cong-tru-nhan-chia/
  ('7ccd03c0-920d-5b61-a652-4c5ba04f1445', 'Cộng Trừ Nhân Chia',
   'Nữ sinh mới của một trường quốc tế danh tiếng liên tiếp chứng kiến chuyện đau lòng và tìm ra điều nhà trường muốn giấu.',
   NULL, 'Chưa phân loại', '2027-01-08', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b1780b68d17a205166647.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b1780b6a9592994936487.webp',
   'https://www.youtube.com/watch?v=Lj66_0E_leE',
   ARRAY['Lý Chí Vỹ (Irving Ly)'], ARRAY['Anh Thư', 'Lâm Thanh Mỹ'],
   ARRAY['Chính kịch', 'Giật gân']),
  -- https://moveek.com/phim/lai-chi-vao-tim-em/
  ('28793b1c-32af-5793-b36c-d894c8a49721', 'Lái Chị Vào Tim Em',
   'Mệt vì ngày nào cũng đi làm xa, Diễm thuê thầy dạy lái xe tên Phúc làm tài xế riêng. Quãng đường dài dần trở nên ngắn hơn.',
   NULL, 'Chưa phân loại', '2027-01-08', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af68420d6e7e382389846.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6af68420bd29f330752542.webp',
   'https://www.youtube.com/watch?v=VeVXMYq2OLs',
   ARRAY['Quản Phương Thanh'], ARRAY['Đỗ Nhật Hoàng', 'Steven Nguyễn', 'LAMOON', 'Tạ Lâm', 'Hứa Minh Đạt'],
   ARRAY['Lãng mạn', 'Chính kịch']),
  -- https://moveek.com/phim/nhat-quy-nhi-ma/
  ('8da21abe-83de-5913-a2f2-cd267407fb64', 'Nhất Quỷ Nhì Ma',
   'Lớp 11A6 lỡ lập một giao ước với quỷ. Giờ phải có người trả giá.',
   NULL, 'Chưa phân loại', '2027-01-15', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae9560f2c76c688426902.webp',
   NULL,
   'https://www.youtube.com/watch?v=U_xpAHr-8Nw',
   ARRAY[]::varchar[], ARRAY[]::varchar[],
   ARRAY['Chính kịch', 'Kinh dị']),
  -- https://moveek.com/phim/vo-boc-cua-quy/
  ('aa640d10-1bd4-5b83-a411-050ff1efded3', 'Vỏ Bọc Của Quỷ',
   'Một gia đình trông rất hoàn hảo, và những lời thao túng không ai bên ngoài nhìn thấy.',
   NULL, 'Chưa phân loại', '2027-01-15', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b22180b0d5ea594597285.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b22180b2b56c630349438.webp',
   NULL,
   ARRAY[]::varchar[], ARRAY[]::varchar[],
   ARRAY['Chính kịch', 'Kinh dị']),
  -- https://moveek.com/phim/mat-vu-ong-2/
  ('09b105f5-be34-5f80-8d0e-487592b20c57', 'Mật Vụ Ong 2',
   'Người nuôi ong Adam Clay trở lại, với một kẻ thù mới và ít lý do để nương tay hơn.',
   116, 'Chưa phân loại', '2027-01-15', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6b1f87264358f504713562.webp',
   'https://cdn.moveek.com/storage/media/cache/large_2x/6b1f86f9147dd333814800.webp',
   'https://www.youtube.com/watch?v=syw1FVYfnBM',
   ARRAY['Timo Tjahjanto'], ARRAY['Jason Statham', 'Jeremy Irons', 'Yara Shahidi', 'Emmy Raver-Lampman', 'Bobby Naderi'],
   ARRAY['Hành động', 'Giật gân', 'Tội phạm']),
  -- https://moveek.com/phim/ky-bang-ha-diem-bung-no/
  ('e8dd01e2-a36e-5e51-b534-c57c52b56df9', 'Kỷ Băng Hà: Điểm Bùng Nổ',
   'Manny, Sid, Diego và cả bầy bước vào chuyến phiêu lưu mới của loạt phim Kỷ Băng Hà.',
   103, 'Chưa phân loại', '2027-02-05', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae95241300d6350938172.webp',
   NULL,
   NULL,
   ARRAY['John Donkin'], ARRAY['Ray Romano', 'John Leguizamo', 'Denis Leary', 'Simon Pegg', 'Queen Latifah'],
   ARRAY['Hài', 'Phiêu lưu', 'Hoạt hình', 'Gia đình']),
  -- https://moveek.com/phim/tham-tu-kien-2-loi-nguyen-hoang-kim/
  ('66f4242a-dd86-5c22-a196-6aa3fbb52b3b', 'Thám Tử Kiên 2: Lời Nguyền Hoàng Kim',
   'Cái chết ở tửu lầu Thanh Trúc dẫn Kiên tới một lời nguyền đang khiến cả kinh thành khiếp sợ.',
   NULL, 'Chưa phân loại', '2027-02-06', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6af95affeb5dc185413726.webp',
   NULL,
   'https://www.youtube.com/watch?v=oNyw3VEjPN0',
   ARRAY['Victor Vũ'], ARRAY['Quốc Huy', 'Ngọc Diệp', 'Quách Ngọc Ngoan', 'Rima Thanh Vy', 'Vĩnh Đam'],
   ARRAY['Chính kịch']),
  -- https://moveek.com/phim/narnia-the-magician-s-nephew/
  ('852a0ee9-c422-50cc-ba0b-e7dafd270dbd', 'Narnia: Cháu Trai Pháp Sư',
   'Digory và Polly thử chiếc nhẫn phép của ông cậu Andrew, và chứng kiến thế giới Narnia ra đời.',
   NULL, 'Chưa phân loại', '2027-02-12', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ad0569eda771824955256.webp',
   NULL,
   'https://www.youtube.com/watch?v=1sXJVSPi88A',
   ARRAY['Greta Gerwig'], ARRAY['David McKenna', 'Beatrice Campbell', 'Emma Mackey', 'Carey Mulligan', 'Ciaran Hinds'],
   ARRAY['Phiêu lưu', 'Gia đình', 'Giả tưởng']),
  -- https://moveek.com/phim/werwulf/
  ('e4314430-90e5-5924-9f5b-7d78f4aba16f', 'Werwulf Ma Sói',
   'Robert Eggers kể lại truyền thuyết người sói: một câu chuyện về đức tin và con thú ẩn trong mỗi người.',
   120, 'Chưa phân loại', '2027-02-26', 'COMING_SOON', ARRAY['2D'],
   'https://cdn.moveek.com/storage/media/cache/hero_poster_2x/6ae951f810b58098257638.webp',
   NULL,
   'https://www.youtube.com/watch?v=m-Oafl9RRa8',
   ARRAY['Robert Eggers'], ARRAY['Aaron Taylor-Johnson', 'Lily-Rose Depp', 'Willem Dafoe', 'Bodhi Rae Breathnach', 'Ralph Ineson'],
   ARRAY['Kinh dị']);

INSERT INTO genres (name)
SELECT DISTINCT unnest(genres) FROM demo_movies
ON CONFLICT (name) DO NOTHING;

WITH inserted AS (
  INSERT INTO movies (public_id, title, description, duration_min, age_rating, release_date, status,
                      supported_formats, poster_url, backdrop_url, trailer_url, directors, cast_members)
  SELECT public_id, title, description, duration_min, age_rating, release_date, status,
         supported_formats, poster_url, backdrop_url, trailer_url, directors, cast_members
  FROM demo_movies d
  WHERE NOT EXISTS (
    SELECT 1 FROM movies m
    WHERE lower(regexp_replace(btrim(m.title), '\s+', ' ', 'g')) = lower(d.title)
  )
  ON CONFLICT DO NOTHING
  RETURNING id, public_id
)
INSERT INTO movie_genres (movie_id, genre_id)
SELECT i.id, g.id
FROM inserted i
JOIN demo_movies d USING (public_id)
CROSS JOIN LATERAL unnest(d.genres) AS wanted(name)
JOIN genres g ON g.name = wanted.name
ON CONFLICT DO NOTHING;

COMMIT;
