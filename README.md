# GitHub Sub-issue Navigator

Menu nổi bên trái hiện cả cây sub-issue chứa issue đang mở trên GitHub, tính từ issue gốc; click để mở nhanh.

![Demo](docs/demo.png)

## Cài đặt (Chrome)
1. Vào https://github.com/truongbt-0855/gh-toolkit → nút xanh **Code** → **Download ZIP** → giải nén.
2. Mở Chrome, gõ `chrome://extensions` vào thanh địa chỉ.
3. Bật **Developer mode** (góc trên bên phải).
4. Bấm **Load unpacked** → chọn thư mục vừa giải nén (thư mục có file `manifest.json`).
5. Mở một issue có sub-issue (hoặc có issue cha) trên GitHub là thấy menu.

⚠️ Đừng xoá thư mục đã giải nén, xoá là extension mất.
Cập nhật bản mới: tải ZIP lại, giải nén đè lên thư mục cũ, rồi bấm ↻ ở extension trong `chrome://extensions`.

## Tính năng
Hiện ở mọi issue nằm trong một cây sub-issue (có sub-issue con, hoặc có issue cha). Hoạt động ở:
- Trang issue thường: `github.com/owner/repo/issues/123`
- Pane issue trong Project: `.../projects/39/views/4?pane=issue&issue=owner|repo|123`

Cây luôn tính từ issue gốc: đang ở sub-issue nào (kể cả sub-issue cấp sâu), extension lần ngược lên issue cha, rồi cha
của cha… tới issue không còn cha, rồi hiện cả cây của issue gốc đó (dòng đầu tiên là issue gốc, header ghi
`Sub-issues của #gốc`). Issue đang xem được tô sáng, các nhánh chứa nó tự mở ra và list tự cuộn tới dòng đó.
Khi đang mở một issue ở side panel thì dòng của issue đó được tô sáng, còn issue của trang có số màu xanh + vạch trái nhạt.

List hiển thị cây phân cấp: thụt lề + đường kẻ theo level, mũi tên ▸ để mở/đóng nhánh con, badge `1/2` = tiến độ
sub-issue con. Mặc định mọi nhánh đều mở sẵn tới cấp sâu nhất. Nhánh mày đóng thì giữ đóng (nhớ theo từng cây trong tab
đó, kể cả sau khi trang load lại); đóng rồi mở lại một nhánh cha thì cả cây con bên dưới lại mở hết. Mở/đóng nhánh ở
đây không đụng tới list Sub-issues của GitHub. Nhánh chưa tải xong con thì hiện dòng "Đang tải…".
Title chỉ hiện các prefix `[...]` tiếng Anh/Việt ở đầu, bỏ prefix tiếng Nhật
(`[Seed data] [CR][機能名] タイトル…` → `[Seed data] [CR]`); rê chuột để xem title đầy đủ, ô lọc vẫn tìm theo title đầy đủ.

Click một dòng ở trang issue → mở trong side panel của GitHub (`/owner/repo/issues/123?issue=owner|repo|456`), list vẫn
giữ nguyên cây. Issue nằm trong list Sub-issues đang hiện trên trang thì mở bằng chính link của GitHub; issue ở nhánh khác
thì extension đổi URL để GitHub tự mở side panel (không reload trang, GitHub chỉ vẽ lại). Click dòng của chính issue
trang → đóng side panel. Ở Project → mở trong pane của Project.
Ctrl/⌘+click hoặc chuột giữa → mở trang của chính issue đó (`/owner/repo/issues/456`) ở tab mới.
Chấm tròn ăn theo **Status trong Project** của từng issue (vòng tròn cùng màu với option Status: Todo xanh dương,
In Progress vàng, Deployed đỏ…); rê chuột xem tên Status, ô lọc tìm được theo Status. Issue không thuộc Project nào
→ chấm đặc như cũ: xanh = open, tím = closed, xám = not planned. Avatar cuối dòng = người được assign (rê chuột xem tên,
ô lọc tìm được theo tên assignee); riêng dòng issue gốc không có avatar vì GitHub không gửi kèm assignee của nó.
Nút ⌖ trên header → cuộn mượt tới khối Sub-issues của GitHub trên trang (khối đó loé viền để dễ thấy); nút chỉ hiện
khi issue của trang có khối Sub-issues.
Kéo header để di chuyển, nút `–` để thu gọn; vị trí & trạng thái được nhớ.

Dev: `git clone` repo rồi Load unpacked thư mục clone; cập nhật bằng `git pull` + ↻. Edge dùng `edge://extensions`.

## Cách hoạt động
Extension không gọi API, không cần token: mỗi issue trong cây được đọc từ `/owner/repo/issues/N/secondary_view`, chính
là JSON mà trang issue của GitHub tự tải (cùng origin, dùng cookie đăng nhập sẵn → chạy được với repo private/SSO,
không gửi dữ liệu đi đâu). Một request cho biết đủ: issue cha (`parent`), danh sách sub-issue con (title, trạng thái,
assignee, tiến độ) và `projectItems` (Status + màu option). Extension không gửi `markAsRead` nên không đánh dấu đã đọc
notification. Đây là endpoint nội bộ của GitHub: nếu GitHub đổi format thì cần sửa `absorb()` / `learn()` trong
`content.js`.
Tối đa 4 request song song, đường lên issue gốc được tải trước. Dữ liệu được nhớ trong `chrome.storage.local`
(tối đa 2000 issue): F5 trang thì hiện ngay cây đã biết, quá 2 phút thì tải lại ngầm, trong lúc tải lại vẫn giữ dữ liệu
cũ. Issue chưa tải lần nào hiện vòng xám nhấp nháy cho tới khi có Status. Nút ↻ tải lại tất cả. Rời một issue (đóng
side panel, sang trang khác) thì issue đó và issue cha của nó tự tải lại, phòng khi vừa sửa gì trong đó; list
Sub-issues của GitHub trên trang thay đổi (thêm / bớt / đóng sub-issue) thì issue đó cũng tự tải lại.
Khi side panel đang mở, trang có 2 khối Sub-issues; extension lấy khối của issue có số khớp (đọc từ `issue-header`).
