# QuickEdit Lite

Trình dựng video ngắn chạy hết trong trình duyệt: video được giải mã, vẽ và mã hoá lại ngay trên máy người dùng (WebCodecs, thư viện [mediabunny](https://mediabunny.dev)), không tải lên máy chủ. Cần Chrome hoặc Edge bản mới (máy tính hoặc Android).

## Chức năng

- **Ghép 2 video thành 1**: "Nối tiếp" (video này hết tới video kia, ↑ ↓ để đổi thứ tự), hoặc "Chia đôi trên / dưới", "Chia đôi trái / phải" (2 video đầu chạy cùng lúc, mỗi video một nửa khung; bấm vào nửa khung để chọn video đó). "Tắt tiếng video này" cho từng video.
- **Cắt khung**: "⛶ Cắt khung", kéo 8 tay nắm hoặc kéo vào giữa để dời; tỉ lệ Tự do, Vừa khung xuất, 9:16, 1:1, 4:5, 16:9.
- **Lưới**: "▦ Lưới" bật lưới chia 3 để căn bố cục (không có trong video xuất).
- **Tự cắt logo AI** (bật sẵn): bỏ 4,07% dưới cùng của mọi video, chỗ có chữ "Dola AI" (cao khoảng 41/1280 px), giống template M2 của bản máy tính. Cắt khung tay vẫn không lấn xuống dải logo (hiện màu đỏ khi cắt khung). Tắt ô này nếu video không có logo.
- **Lọc màu lạnh** có độ mạnh.
- **Kéo để cắt clip**: thanh hình dưới khung xem; kéo 2 mép vàng để cắt đầu/cuối, kéo giữa để dời đoạn giữ lại, bấm để tua. "✂ Tách tại đây" (phím S).
- Zoom/di chuyển và keyframe, khung 9:16, 16:9, 1:1, 4:5, xuất MP4 1080p/720p.

- **Lời đọc**: chọn file mp3 (hoặc kéo vào), chạy từ giây đầu của video, có âm lượng; nghe được khi xem trước và có trong video xuất.
- **Điện thoại**: khung xem, thanh cắt và nút phát luôn ở đầu màn hình khi cuộn phần chỉnh; nút to cho ngón tay; chụm 2 ngón trên khung xem để zoom.

## Kế hoạch từ QuickPrompt

Nút **"Dựng trên web"** trên trang kế hoạch của QuickPrompt mở trang này với địa chỉ `…/#site=<QuickPrompt>&token=<mã>`
(mã chỉ dùng cho 1 kế hoạch, 12 giờ; trang xoá nó khỏi thanh địa chỉ ngay khi đọc). Trang tải 2 video và lời đọc của
kế hoạch, tắt tiếng gốc của 2 video khi có lời đọc. Xuất xong bấm **"⬆ Gửi lên kế hoạch"**: video vào mục "Video thành phẩm"
(QuickPrompt mở phiên tải lên Google Drive, file đi thẳng từ trình duyệt lên Google). Kế hoạch chỉ có lời đọc dạng chữ thì
bản web chưa đọc thành giọng: chọn file mp3.

Phía QuickPrompt cần biến môi trường `QUICKEDIT_WEB_URL` = địa chỉ trang này (ví dụ `https://quickedit-lite.onrender.com`):
chỉ địa chỉ đó được gọi `/api/quickedit` từ trình duyệt (CORS), và nút "Dựng trên web" mở đúng địa chỉ đó.

## Chạy

```bash
npm install
npm run dev      # http://localhost:5174
npm run build    # ra dist/
```

## Đưa lên Render (miễn phí)

render.com → **New → Blueprint** → chọn repo này (`render.yaml` tạo Static Site: lệnh build `npm install && npm run build`, thư mục `dist`).
Hoặc **New → Static Site** với đúng hai giá trị đó. Static site của Render miễn phí, không ngủ, có HTTPS (WebCodecs cần HTTPS).
