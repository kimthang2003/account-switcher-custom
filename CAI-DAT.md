# Account Switcher custom cho Paseo

Bản tùy chỉnh từ [dutchakdev/account-switcher](https://github.com/dutchakdev/paseo-plugin-account-switcher) 0.10.1 có tính năng tạm dừng tài khoản, chuyển nhiều agent và tiếp tục khi quota hồi.

## Cài qua Git

Đẩy nội dung thư mục này lên Git sao cho `paseo-plugin.json` nằm ở gốc repo.
Trên máy chạy daemon Linux hoặc macOS, chuẩn bị Paseo >=0.11.0, Node.js >=22.12.0, npm, Git và CLI Codex hoặc Claude.
Daemon cần đọc được repo và tải được @iarna/toml từ npm nếu chưa có trong bộ nhớ đệm.

Trong Settings → Plugins, bật plugin và nhập URL Git của repo custom vào ô cài đặt.
Nếu dùng CLI, thay URL mẫu bằng URL repo của bạn.

```sh
paseo plugin install https://github.com/OWNER/REPO.git
paseo plugin ls account-switcher
```

Paseo chạy npm ci theo npm-shrinkwrap.json rồi biên dịch plugin. Mở Accounts, chọn Enable và đăng nhập trên máy mới.
Nếu đã cài plugin cùng ID account-switcher, hãy tắt tích hợp trong Accounts trước khi thay bản cũ.

## Cài từ thư mục local

Chạy `sh install.sh` tại thư mục này và giữ thư mục sau khi cài.
