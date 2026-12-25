# App đếm điểm (đồng hồ + điện thoại): Backlog

Backlog của `watch/`. Game Godminton có backlog riêng. Đánh dấu `[x]` khi xong.
Ưu tiên: **P0** = cần trước khi đưa cho người khác dùng, **P1** = cài cho nhiều người, **P2** = thêm hãng đồng hồ, **P3** = để sau.

Lập ngày 2026-12-25, từ việc tìm hiểu cách các app khác cài và nối với Mi Band 10. Mục nào ghi *(chưa thử)* là mới đọc tài liệu hoặc mã, chưa chạy trên máy thật.

## P0. Khoá ký (làm trước khi có người dùng ngoài)
- [ ] Tạo khoá ký mới, lưu **ngoài git**, có bản sao lưu. Mất khoá là không cập nhật được app đã phát hành
- [ ] Mật khẩu để ở `~/.gradle/gradle.properties` hoặc biến môi trường, không để trong repo
- [ ] Ký lại cả APK và `.rpk` bằng khoá mới, gỡ bản cũ trên điện thoại và band rồi cài lại
- [ ] Bỏ các file khoá cũ khỏi repo, thêm `*.jks`, `*.p12`, `*.pem` vào `.gitignore`
- [ ] `build.gradle.kts`: thiếu keystore thì bản release phải **báo lỗi**, không lặng lẽ ký bằng khoá debug
- [ ] Khi tạo app trên Google Play: chọn dùng khoá của mình cho Play App Signing. Để Google tự tạo khoá thì APK khác chữ ký với `.rpk`, Mi Fitness sẽ không chuyển tin

## P0. Mất chiều band → điện thoại
Nguyên nhân nghi nhất (đọc mã SDK `xms-wearable-lib_1.4` ngày 2026-12-25, **chưa tái hiện**): Mi Fitness bị Android tắt giữa trận. SDK tự nối lại khi app gửi tin, nhưng **không đăng ký lại listener**. Khớp với lần thử 2026-09-30 trong README.
- [ ] Tái hiện: đang chơi thì dừng Mi Fitness, bấm điểm trên band, xem `adb logcat -s BandDiag`
- [ ] Nghe `ServiceApi.registerServiceConnectionListener`; mỗi lần dịch vụ nối lại thì đăng ký lại listener
- [ ] Trường hợp `removeListener` lỗi thì SDK vẫn giữ listener cũ và `addListener` báo "you have registered": cần cách thoát, không bắt người dùng tắt app
- [ ] `isWatchConnected` đang trả về "đã từng thấy band", nên đèn xanh mãi. Đổi thành trạng thái thật của từng chiều
- [ ] Sau khi nối lại, tự hỏi tỉ số từ band (`request_current_state`)

## P1. Mi Band: app tự cài `.rpk`, không cần Notify
Mục tiêu: người dùng bấm "Cài lên vòng tay" trong app; lúc dev thì build xong cài bằng một lệnh.

Luồng cần làm (Gadgetbridge và các app chỉ đường đều đi theo hướng này):

1. Có **khoá ghép đôi** của band (32 ký tự hex, mỗi band một khoá, khác với khoá ký)
2. Mi Fitness nhả band
3. Nối Bluetooth Classic SPP, dự phòng BLE dịch vụ `FE95`
4. Xác thực hai chiều bằng khoá ghép đôi, sau đó mã hoá AES-CCM
5. Xin cài (lệnh nhóm 20): package, versionCode, kích thước. Band có thể từ chối ở bước này
6. Gửi file theo từng phần (lệnh nhóm 22, loại 64), có MD5 và CRC32
7. Chờ band báo cài xong, đọc lại danh sách app để kiểm tra đúng phiên bản

Việc cần làm:
- [ ] **Thử trước, chưa viết mã:** cài `.rpk` hiện tại bằng Gadgetbridge + khoá ghép đôi, trên band của mình. Được thì hướng này chạy
- [ ] Hỏi vài người dùng Band 10 bản Global thử tương tự. Có nguồn nói firmware Global chặn app ngoài, nguồn khác nói cài được
- [ ] Lấy khoá ghép đôi: đọc từ file log của Mi Fitness (người dùng tự xuất file). Chỉ lưu trên máy, mã hoá bằng Android Keystore, không gửi đi đâu
- [ ] Module Kotlin: kết nối, xác thực, liệt kê app, cài, gỡ
- [ ] Màn cài: tiến trình, thử lại, báo rõ lý do (sai khoá, Mi Fitness đang giữ band, band đầy, band từ chối)
- [ ] Máy Xiaomi/Redmi/POCO: dịch vụ Xiaomi Interconnectivity có thể giành kết nối, cần hướng dẫn riêng
- [ ] Đóng `.rpk` sẵn trong APK, app so versionCode để mời cập nhật
- [ ] Lệnh dev `deploy.ps1 -Direct`: build, đẩy `.rpk`, bảo app cài, in log

Sau khi cài, chọn một trong hai cách chuyển điểm:
- [ ] **A (làm trước):** trả band về Mi Fitness, giữ nguyên mã XMS hiện tại. Ít việc, nhưng vẫn phải làm thứ tự bắt tay trong README
- [ ] **B (làm sau):** app giữ kết nối trực tiếp suốt trận, không cần Mi Fitness. Bỏ được lỗi một chiều do Mi Fitness bị chặn chạy nền, nhưng Mi Fitness không đồng bộ được trong lúc chơi. Phải tự làm chiều band → điện thoại; bản hai chiều của Gadgetbridge (PR 7250) chưa được gộp

Giấy phép: Gadgetbridge là AGPL-3.0. Đọc để hiểu giao thức rồi tự viết; chép mã thì app của mình cũng phải mở mã theo AGPL. Không dùng mã của app đóng, không phát hành bản Mi Fitness đã chỉnh sửa.

## P1. App điện thoại dùng được khi không có đồng hồ
- [ ] Bảng điểm, giọng đọc và ghi trận chạy đủ khi không có đồng hồ; đồng hồ là phần thêm
- [ ] Màn chọn đồng hồ, chỉ hiện hướng dẫn của hãng đã chọn
- [ ] Kiểm tra bản quyền nhạc và clip giọng trước khi đưa lên store
- [ ] Trang chính sách quyền riêng tư (camera, micro, Bluetooth)

## P2. Đồng hồ hãng khác
Mỗi hãng một app đồng hồ riêng. Dùng chung: luật tính điểm, định dạng tin nhắn, app điện thoại.

- [ ] **Chuẩn bị chung:** tách lớp giao tiếp đồng hồ thành một giao diện (`connect`, `send`, `onMessage`, `isAppInstalled`, `launchApp`); XMS hiện tại là bản cài đặt đầu tiên. Viết tài liệu định dạng tin nhắn

### 2a. Wear OS (làm đầu tiên)
Samsung Galaxy Watch 4 trở lên, Pixel Watch, Xiaomi Watch 2... Người dùng cài thẳng từ Google Play.
- [ ] Module `wear/` (Kotlin, Compose for Wear OS): hai nút cộng điểm, hoàn tác, điểm hiện tại, rung khi bấm
- [ ] Nối bằng Data Layer (`MessageClient`, `DataClient`). Bắt buộc cùng `applicationId` và cùng khoá ký với app điện thoại
- [ ] Giữ màn hình sáng trong trận; đếm tiếp được khi mất kết nối rồi đồng bộ lại
- [ ] Thử trên máy ảo trước, sau đó trên đồng hồ thật
- [ ] Phát hành bản Wear OS trên Play, có vòng duyệt riêng. Ghi chú cũ: `phone/docs/wearos.md`, `wearos_implement.md`

### 2b. Amazfit (Zepp OS)
- [ ] App đồng hồ bằng Zepp OS (JavaScript). Tin nhắn đi qua Side Service nằm trong app Zepp, không nối thẳng tới app của mình *(chưa thử)*
- [ ] Tìm cách nối Side Service với app điện thoại. Chưa rõ, phải làm trước khi viết giao diện
- [ ] Gửi duyệt qua Zepp Developer Console; tài liệu ghi 1–5 ngày làm việc

### 2c. Huawei
- [ ] Đăng ký tài khoản nhà phát triển, xin quyền **Wear Engine**. Phải chờ duyệt nên xin sớm
- [ ] App đồng hồ Lite Wearable, nhắn tin bằng Wear Engine P2P *(chưa thử)*
- [ ] Phát hành app đồng hồ trên AppGallery

### 2d. Garmin
- [ ] App đồng hồ bằng Connect IQ (Monkey C), nối qua Connect IQ Mobile SDK và app Garmin Connect *(chưa thử)*
- [ ] Phát hành trên Connect IQ Store

### 2e. iPhone và Apple Watch
- [ ] App iPhone: Flutter dùng lại được phần lớn, phần camera và cầu nối đồng hồ phải viết lại
- [ ] App Apple Watch (SwiftUI) nối bằng WatchConnectivity
- [ ] Mi Band trên iPhone: SDK Xiaomi đang dùng là bản Android. Có app khác làm được, chưa rõ cách

## P3. Để sau
- [ ] Band khác của Xiaomi (9, 9 Pro, 10 Pro, 11): màn hình khác cỡ, phải chỉnh giao diện và thử máy thật
- [ ] Một điện thoại nhận điểm từ hai đồng hồ (mỗi đội một cái)

## Nguồn
- Gadgetbridge: [XiaomiRpkService](https://codeberg.org/Freeyourgadget/Gadgetbridge/src/branch/master/app/src/main/java/nodomain/freeyourgadget/gadgetbridge/service/devices/xiaomi/services/XiaomiRpkService.java), [PR 7250](https://codeberg.org/Freeyourgadget/Gadgetbridge/pulls/7250)
- [BandNav](https://github.com/minhngoc2512/bandnav): hướng dẫn lấy khoá từ log Mi Fitness, tự cài app lên Band 10
- [WristNav: ghi chú nghiên cứu](https://github.com/whooslizi/wristnav-vela/blob/HEAD/docs/research.md)
- [Xiaomi Vela FAQ](https://iot.mi.com/vela/quickapp/en/guide/other/faq.html)
