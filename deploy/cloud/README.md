# AI客服：云端部署准备

本目录是待部署模板，未购买服务器、修改DNS、连接服务器或切换现有微信接待。原电脑、cpolar、现有回调和接待模式继续使用原配置。服务器与域名准备好并确认切换窗口后，再执行正式部署。

优先使用下述 Linux + systemd + 主机 nginx 方案。Docker 是同一服务的替代运行方式，不能与 systemd 后台同时占用4317端口。后台只监听127.0.0.1，公网只开放 nginx 的HTTPS入口；不要开放4317、4318或数据库目录。

## 1. 服务器、域名与目录

建议起步：大陆地区、x86_64、Ubuntu 24.04 LTS、4vCPU/8GB、100GB以上SSD、固定公网IPv4、5–12Mbps公网带宽。模型通过API调用，不需要GPU。该配置是6–15名客服、4–10家店初期使用的工程估算，正式容量仍须根据消息量、附件量与模型并发压测；不能用“客服人数”推导无限消息并发。

2026-11-26从腾讯官方活动公开只读接口核对：4核8GB/120GB SSD/10Mbps/1500GB月流量，轻量产品首单一年报价630元；企业实名且首单可选180GB/12Mbps/2000GB月流量一年690元。优先核对这两项活动资格与结算价，无需直接选择普通产品页2499元/年方案。首购优惠不代表续费同价；完整官方链接、匿名请求与报价证据见[实施计划](../../docs/cloud-rollout-plan.md)。尚未为用户账号验证购买资格或下单。

准备一个域名及子域名，例如 `support.你的域名`。按服务商流程完成域名实名、ICP备案、DNS与HTTPS证书；账户和资源主体根据实际用途确定。所需服务器购买期限见[云端实施计划](../../docs/cloud-rollout-plan.md)。

服务器目录约定：

| 路径 | 内容 | 权限 |
|---|---|---|
| `/opt/ai-kefu/releases/<版本>` | 经过验证的程序，只读 | root所有 |
| `/opt/ai-kefu/current` | 当前版本的符号链接 | root管理 |
| `/var/lib/ai-kefu` | 数据库、加密渠道/模型凭据、回调队列 | ai-kefu所有，0700 |
| `/etc/ai-kefu` | 后台环境配置、实例主密钥、首次初始化口令 | ai-kefu可读，禁止其他用户访问 |
| `/var/backups/ai-kefu` | 私有备份；不得置于网站根目录 | 0700 |

先由服务器管理员安装官方Node.js 24、nginx与证书工具，创建专用无登录服务用户 `ai-kefu`，准备以上目录。确认 `/usr/bin/node --version` 是24或更新版本；实际路径不同则相应修改service文件。此项目使用 `node:sqlite`，不能用Node18/20代替。未安装或执行任何云端软件。

## 2. 制作干净的发布包

在可信构建环境运行 `npm ci` 和 `npm run build`。发布包只包含 `package.json`、`package-lock.json`、`server/`、`shared/`、`src/`、`dist/`、本目录与必要说明。运行时后台使用Node内置模块；前端依赖已打包进dist。不要复制 `data/`、`.env`、`logs/`、`backups/`、浏览器资料、Cookie、证书私钥、cpolar登录资料或现有店铺密钥。

为发布文件生成SHA-256清单，核对后上传到新的版本目录。代码文件由root管理，运行用户不应有修改程序或nginx配置的权限。切换 `current` 链接是服务器管理员的发布操作，员工的“刷新配置”不具备程序发布权限。

## 3. 首次建立云端实例

先使用空数据目录，明确配置 `SUPPORT_SEED_DEMO=0`，避免将演示店铺当作已接入店铺。把 `ai-kefu.env.example` 复制为 `/etc/ai-kefu/ai-kefu.env` 并替换真实HTTPS域名；保持环境文件0600。复制 `ai-kefu.service` 到systemd配置目录。

以下命令仅是服务器准备后的操作说明，本次未执行。以有权限的管理员创建目录并赋予专用用户，不能使用原Windows账号或把文件设为777：

```bash
sudo install -d -o ai-kefu -g ai-kefu -m 0700 /etc/ai-kefu
sudo install -d -o ai-kefu -g ai-kefu -m 0700 /var/lib/ai-kefu
sudo install -d -o ai-kefu -g ai-kefu -m 0700 /var/backups/ai-kefu
sudo -u ai-kefu /usr/bin/node /opt/ai-kefu/current/deploy/cloud/prepare-instance.mjs --directory /etc/ai-kefu
```

生成器不会覆盖任何既有密钥，也不显示密钥内容：

- `master.key`：32随机字节的标准base64，共44字符，文件0600；用于加密该实例的店铺与AI凭据。丢失后无法从加密文件恢复凭据。部署升级时保留，不得每次重建。
- `bootstrap.token`：32随机字节的base64url，共43字符，文件0600；在首次注册超级管理员时输入。服务器不会通过未登录接口返回口令。管理员在自己的受控终端读取，避免粘贴到聊天、工单、日志或下载包。首次成功注册后，数据库禁止第二次认领。

先备份主密钥到独立加密的管理员保管位置，不能与公开安装包或员工配置一起分发。程序升级保留原数据库、主密钥和初始化文件。首次注册成功后仍保留受保护的初始化文件；数据库禁止再次认领，不能盲删仍被服务配置引用的文件。

配置真实域名、证书与nginx，先保留 `/wechat/callback` 的404规则。nginx模板的上传请求上限为280MiB，代理超时300秒，兼容200MiB附件及base64开销；应用和平台的更低限制仍有效。微信附件当前每件上限30MiB，不能通过增大nginx绕过。

预检与启动示例：

```bash
sudo systemd-analyze verify /etc/systemd/system/ai-kefu.service
sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable --now ai-kefu
sudo systemctl status ai-kefu --no-pager
curl --fail --silent --show-error https://support.你的域名/api/health
```

`ExecStartPre` 自动执行 `preflight.mjs`，只打印检查名称和布尔状态，不输出密钥。健康接口仅表示后台存活，不能证明店铺已连接或AI已回复。先通过HTTPS注册超级管理员并验证登录，再填写模型凭据、店铺和员工权限。密码与密钥直接填写HTTPS界面，不写进发布配置或聊天。

需要防火墙时：443公开；80仅用于跳转或所选证书验证；SSH仅允许管理员来源。4317/4318必须保持环回监听。不要让云负载均衡或隧道直接公开后台HTTP端口。

## 4. Windows旧数据与第一家微信店迁移

Windows的DPAPI加密文件绑定原电脑/Windows用户，不能直接复制到Linux继续使用，也不能把原数据目录整体覆盖云端。`lan-access.json`、LAN证书与DPAPI会话资料不属于云端配置。首次验证建议使用云端空实例，重新填写保存好的模型与店铺密钥；无需重置微信AppSecret。

商品、知识与历史会话需要保留时，先做经过校验的一致性快照，在隔离实例演练迁移。旧数据库包含人员权限、登录状态、店铺开关、待发消息与旧回调地址；不能在未清理这些状态前启动第二套真实接待。当前模板不含自动Windows数据迁移工具。正式迁移须核对记录数量、附件、员工权限及待发消息，并重新输入DPAPI保护的凭据。原电脑数据和加密文件保留为回退依据。

第一家微信小店的回调步骤：

1. 超级管理员在云端保存该店AppID、AppSecret、回调Token、消息加密密钥与中继令牌；接待保持暂停。按平台要求把新服务器实际出口IPv4加入IP白名单，验证凭据与模型连通。
2. 配置 `wechat-gateway.env.example` 的AppID，保存为 `/etc/ai-kefu/wechat-gateway.env`。复制 `ai-kefu-wechat.service` 并启动。此runner读取云端加密凭据，数据库位于 `/var/lib/ai-kefu`，只监听127.0.0.1:4318。
3. 把nginx中 `/wechat/callback` 的404规则替换成 `nginx-wechat-callback.conf.example` 的精确路径块，校验nginx后再重新加载。`/relay/` 永远保持公网不可访问。
4. 该店后台的中继地址填 `http://127.0.0.1:4318`，公网回调地址填 `https://support.你的域名/wechat/callback`。在微信官方后台验证这条回调，成功后核对云端验证记录。不得只看HTTP健康就启用真实接待。
5. 在已确定的切换窗口停止旧接收/接待进程，确认没有两套AI同时回复；再切换该店回调与API接待。用买家实测问候、商品上下文、图片及售后等候提示和人工分配，再邀请员工进入同一后台。
6. 若真实消息未到达或回复失败，按切换前记录恢复原回调与接待方式、启动原服务，再检查回执。不要因云端窗口已打开就关闭原电脑或cpolar。

以上需要已购买的服务器、域名与明确切换安排；本次未连接或更改微信官方后台。

0.3.88 的云端接收器支持同一4318端口和 `/wechat/callback` 入口接入多家微信店。回调按各店独立令牌验证签名并核对AES/AppID绑定；消息拉取与确认按各店独立中继令牌认证。每店有独立的加密消息队列和回调验证状态。原先单店的 `local-wechat-<AppID>.sqlite` 队列继续使用，不迁移或清空；既有外部中继配置不会自动改动。

升级程序后还需单独启用新版接收服务：先完成只读预检，再受控短重启接收器并验证 `/capabilities`。此步骤不能宣称零中断，需保留旧服务配置以便失败时恢复，不能删除队列或恢复旧业务数据库。主后台和接收器必须使用同一数据目录和服务器主密钥。

添加新店时，在“微信小店·自研客服对接”中选中该店，点击“使用本服务器接入”，系统只填入已配置HTTPS站点的回调地址和固定环回中继地址；再填写本店AppID、AppSecret并保存、验证。从该店配置复制Token和EncodingAESKey到微信消息推送页面，平台验证通过后，再由微信小店超级管理员完成自研客服切换并逐店测试真实收发和人工接管。此按钮不会自动保存、切换或启用店铺，也不会改动已接通店铺的地址或密钥。不能把另一家店的令牌复制过来绕过401。

接入能力不代表容量已经过所有店铺峰值验证；应逐店上线并关注积压、磁盘和错误状态。其他渠道仍须取得各自官方接口授权并实现实际消息连接，不能把网页登录状态视为已接入。

## 5. 备份、恢复和版本回退

数据库内含聊天、附件、员工账号和权限；备份同样属于私有业务数据，不提供公网下载。备份目录至少保证可用空间大于当前数据总量，并额外保留升级前快照。

当前 `backup.mjs` 采用短时停写的一致性备份：先停止后台与已配置的微信网关，脚本检查4317/4318不在监听，再使用SQLite备份API分别备份数据库、检查完整性、复制加密配置，最后生成SHA-256清单。只有 `manifest.json` 中 `complete:true` 的目录才是成功备份。失败目录保留供排查，不自动删除业务数据或旧备份。

```bash
sudo systemctl stop ai-kefu-wechat ai-kefu
sudo -u ai-kefu /usr/bin/node /opt/ai-kefu/current/deploy/cloud/backup.mjs --data /var/lib/ai-kefu --backup-directory /var/backups/ai-kefu
sudo systemctl start ai-kefu ai-kefu-wechat
```

如果没有安装微信网关服务，只停止/启动已安装的后台。命令失败时先确认备份结果，再恢复接待；不要忽略错误继续切换。该检查针对默认4317/4318，并不能识别另一个容器/服务器的数据写入者；部署必须保证只有这一套服务写此数据目录。

主密钥放在 `/etc/ai-kefu`，不包含在数据备份中。另行使用管理员保管的加密备份保存主密钥、环境配置和证书恢复资料，并记录该快照对应的程序版本；没有同一主密钥无法解密模型与渠道凭据。离机备份须先加密，再存入受控备份位置；本脚本不向第三方上传。

恢复演练：验证清单哈希及SQLite `PRAGMA quick_check`；恢复到新的0700目录，带上对应主密钥；隔离环境中不要启用真实回调和自动回复；检查人员、知识、聊天和附件。确认后在维护窗口停止写入，将完整恢复目录切换为活动数据目录，恢复所有者/0600文件权限，并做HTTPS登录及真实收发验收。先保留原活动数据目录，不能原地覆盖或同时运行两套真实接待。

更新程序：完成备份 → 上传新版本目录并核对哈希 → 停止服务 → 切换 `current` → 启动并核验 → 员工刷新。当前发布入口记录版本，不会自动下载安装程序。若数据库发生不兼容迁移，回退必须使用“旧程序 + 升级前数据库及凭据快照”，不能仅把程序指回旧版本。切换后产生的新消息先另存并核对，避免恢复快照丢失新会话。

## 6. Docker替代方案

`Dockerfile` 只复制列出的代码和构建产物，不复制现有数据/密钥。构建后审核镜像、固定版本标签（正式版建议记录基础镜像digest），再按 `compose.yaml.example` 运行。应用当前固定监听127.0.0.1，因此使用Linux `network_mode: host`，没有 `ports:`；nginx运行在同一宿主机。此配置不用于Docker Desktop/Windows，也不启动微信回调网关。

容器固定UID/GID1000；宿主机数据目录与0600密钥文件必须明确授权给该UID，不能用0444放宽密钥权限。bind mount文件路径必须事先存在且为普通文件。compose中的路径环境变量仅传文件位置，密钥本身不会进入环境变量。保持master.key与bootstrap.token在容器中只读，数据目录持久化，根文件系统只读。

构建/校验示例（在正式准备好的Linux环境）：

```bash
docker build -f deploy/cloud/Dockerfile -t ai-kefu:已审核版本 .
docker compose -f deploy/cloud/compose.yaml.example config --quiet
```

systemd模板不依赖Docker。如果采用Docker，需另行完成镜像安全更新、运行用户授权、网关运行方案及实际Linux验收。本次仅在Windows校验脚本和隔离数据；未运行Linux systemd、nginx、Docker或公开HTTPS验证。

## 7. 对外销售的边界

现在适合“一位客户一套独立后台/数据/主密钥”，该客户超级管理员邀请自己的员工，共用这位客户的店铺、会话和配置。员工登录后读取服务器配置，无需分发店铺密钥。你更新中央后台一次，同事重新加载即可看到新版。

“软件发行者 → 多个客户超级管理员 → 员工”的发行管理台、租户隔离、授权到期/付费、签名更新与自动回滚、短信验证码服务以及原生桌面安装包，需要单独实现和验收；本目录不宣称这些已完成。客户端名称可以是“AI客服”，现阶段先交付统一HTTPS后台和干净访问入口，不能承诺Windows7浏览器完整兼容。
