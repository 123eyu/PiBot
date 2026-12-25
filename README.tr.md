# Pi Bot

**Pi'ye ne istediğinizi söyleyin. Bir yapay zekâ Bot ekibi bunu kendi bilgisayarınızda planlar ve yapar; riskli her adım, telefonunuzdan bile verebileceğiniz onayınızı bekler.** Açık kaynaklı ve yerel öncelikli; macOS, Windows ve Linux'ta çalışır ve bir Android uygulaması vardır. [pi](https://github.com/earendil-works/pi) ajan çekirdeği üzerine inşa edilmiştir.

- **Varsayılan olarak güvenli.** Komutlar bir sanal alanda (sandbox) çalışır, her araç çağrısı tek bir politika motorundan geçer ve her değişiklik incelemeniz için listelenir; macOS'ta otomatik kontrol noktalarından geri alınabilir.
- **Her yerden onaylayın.** Android uygulaması bilgisayarınıza uçtan uca şifreli bir bağlantıyla bağlanır. Telefonunuzdan bir adımı onaylayın; Botlar işi bitirip sonucu geri gönderir.
- **Kodlama ajanlarınızı getirin.** Claude Code, Codex, Cursor, OpenCode ve Antigravity, doğrudan ve grup sohbetlerinde Bot olarak katılır ve aynı onaylardan geçer.
- **Sizin.** Apache-2.0, telemetri yok; Ollama ile yerel modeller veya kendi API anahtarlarınız.

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/pibotspace/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/pibotspace/PiBot?include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/en/guides/"><img alt="Docs" src="https://img.shields.io/badge/docs-pibot.space%2Fen%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="15 saniyede Pi Bot (sesli 60 saniyelik video için tıklayın)"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">60 saniyelik videoyu izleyin</a> · <a href="https://pibot.space">İndir</a> · <a href="docs/guide/README.md">Kullanıcı kılavuzu</a> · <a href="https://pibot.space/en/guides/">Çevrimiçi belgeler</a></p>

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

Pi Bot, adlandırılmış Botlardan oluşan bir ekibin kendi bilgisayarınızda çalıştığı bir masaüstü uygulamasıdır. Bir Bot ile doğrudan sohbet edebilir veya birkaçını bir grup sohbetine alıp onlara bir çalışma klasörü verebilirsiniz; plan yapar, komut çalıştırır, dosya düzenler ve işi birbirine devrederler, riskli her adım ise onayınızı bekler. "Beyin" de makinenizde çalışır: sohbetler, dosyalar, bellek ve anahtarlar yerelde kalır ve gönderdiğiniz istemleri yalnızca seçtiğiniz model sağlayıcısı görür.

Web sitesi ve indirmeler: <https://pibot.space> · Kullanıcı kılavuzu: [docs/guide](docs/guide/README.md) · Çevrimiçi belgeler: <https://pibot.space/en/guides/>

## Sponsors

<a href="https://modelgo.ai/?utm_source=pibot&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=pibot&amp;ad_group_id=readme" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/modelgo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/sponsors/modelgo-light.svg" />
    <img src="docs/assets/sponsors/modelgo-light.svg" alt="ModelGo" height="36" />
  </picture>
</a>

One API key, every model.

## Yenilikler

**v0.3.0**
- **Daha az kart, aynı güvenlik:** Korumalı alanda (Windows'ta WSL2 veya Windows Sandbox) geri alınabilen komutlar ve ağ erişimi olmadan çalışma klasörü dışındaki dosyaları yalnızca okuyan komutlar artık tek tek onay istemez. Korumalı alan dışında kartlar işlemin neden onay gerektirdiğini açıkça anlatır (#77) — kurulumlara ve testlere kalıcı izin verebilirsiniz, ancak dışarıya veri gönderme, ödeme ve kalıcı silme işlemleri her seferinde onay gerektirir.
- **Yenilenen arayüz:** Klasör, model ve düşünme düzeyi mesaj kutusunun altına taşındı, sizi bekleyen işler tek yerde toplandı, Settings artık arama yapabileceğiniz tam sayfa bir görünümde ve avatar renginizi seçebilirsiniz. Herhangi bir uygulamada Option + Space (Windows ve Linux'ta Alt + Space) ile Quick ask'ı açın, @ yazarak Bot değiştirin veya menü çubuğundan ya da sistem tepsisinden ilerlemeyi izleyip rutinleri duraklatın.
- **Sohbetler ve gruplar:** Yanıtı yeniden oluşturabilir, mesajınızı düzenleyip tekrar gönderebilir ve sıradaki mesajları değiştirebilirsiniz — her yanıtın altında Bot'un ne okuduğunu, ne yaptığını ve maliyeti gösteren tek satırlık bir döküm yer alır. Grubu üç şablondan biriyle başlatın, bir adım başarısız olursa tek karttan nasıl devam edeceğinizi seçin ve sonunda adımların, üyelerin ve dosyaların özetini görün.
- **Daha fazla yerde çalışın:** GitHub Copilot, Kimi Code, Qwen Code, Cline ve Windows'ta WSL içinde kurulu ajanları model anahtarı olmadan kullanabilir, Bot'unuzu bir SSH sunucusunda veya WSL içinde çalıştırabilirsiniz. Yenilenen telefon uygulamasında beş sekme ve rutinleri açıp kapatma seçenekleri var, web sitesinden indirilen Android sürümünde Bot'un telefonunuzu kullanmasına da izin verebilirsiniz (varsayılan olarak kapalı).
- **Daha fazlası:** Rutinler için webhook desteği, ön kontrollerde daha az yanlış alarm, yenilenen To-dos, Routines ve Records sayfaları, isteğe bağlı değerlendirme modeli Jev (varsayılan olarak kapalı) ve daha sade karşılama ve Connections sayfaları. Bu sürüm ayrıca Live Island üzerinden yüksek riskli işlemleri onaylama ve geri alınan değişiklikleri kısa süre içinde geri yükleme seçeneklerini, kararlılık iyileştirmelerini ve Electron 44.9.1 ile gelen güvenlik düzeltmelerini içerir.

Önceki sürümler: [Web sitesindeki sürüm notları (İngilizce)](https://pibot.space/en/releases/) ·
[Tüm sürümler](https://github.com/pibotspace/PiBot/releases)

## Neler yapar

- **Botlar ve roller.** Bir ada, bir role (geliştirici, araştırmacı, yazar, çevirmen, …), kendi modeline, becerilerine, izinlerine ve belleğine sahip Botlar oluşturun.
- **Doğrudan ve grup sohbetleri.** Bir grupta planlama yapan, adımları üyelere devreden ve sonuçları toplayan bir koordinatör bulunur; plan çalıştırılmadan önce onaylarsınız.
- **Çalışma klasörleri ve değişiklikler.** Botlar seçtiğiniz klasörler içinde çalışır. Her değişiklik listelenir, gözden geçirilebilir ve macOS'ta otomatik kontrol noktalarından geri yüklenebilir.
- **Onaylar ve izinler.** Her araç çağrısı tek bir politika motorundan geçer. Komutlar bir korumalı alanda ([`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)) çalıştırılır ve onaylar, komutlar ile dışarıya gönderilen her şey bir denetim günlüğüne yazılır.
- **Rutinler ve yapılacaklar.** Zamanlanmış, klasör tarafından tetiklenen ve bağlantı tarafından tetiklenen görevler.
- **Bağlantılar.** Uygulamalar, MCP sunucuları, beceriler ve bilgi tabanları.
- **Modeller.** Ollama aracılığıyla yerel modeller, OpenRouter, kendi API anahtarlarınız ve desteklenen abonelik oturum açmaları.
- **İsteğe bağlı diğer cihazlar.** Bir Android uygulaması, başka bilgisayarlarda veya sunucularda çalışan yürütücüler (runners), kendi barındırabileceğiniz bir aktarıcı (relay) ve ACP üzerinden düzenleyicilerden kullanım.
- **Topluluk istemcisi:** [HarmonyOS NEXT](../../tree/community/harmony) (resmî değil, yazarı tarafından sürdürülüyor).

Pi Bot; macOS 13 Ventura veya üzeri, Windows 10 / 11 ve 64-bit Linux üzerinde çalışır. Telemetri içermez ve Pi Bot'un kendi sunucuları sohbetlerinizi veya dosyalarınızı asla almaz. Seçtiğiniz model sağlayıcısı dışında yalnızca güncelleme kontrolleri, Botlarınızın kullandığı web siteleri ve aramalar ile açtığınız özellikler (telefon, yürütücüler, bağlantılar) için bağlantı kurar; her biri önceden açıklanır. Tüm giden bağlantılar için [docs/privacy](docs/privacy/en/outbound-connections.md) dosyasına bakın.

## Kurulum

Masaüstü uygulamasını <https://pibot.space> adresinden indirin, ardından [Başlangıç](docs/guide/en/01-getting-started.md) kılavuzunu izleyin.

Sürümler henüz bir Apple Developer ID veya Windows kod imzalama sertifikasıyla imzalanmıyor:

- **macOS, ilk açılış:** macOS uygulamayı doğrulayamadığını söylerse Sistem Ayarları › Gizlilik ve Güvenlik'te bir kez **Yine de Aç**'a tıklayın.
- **macOS, güncellemeler:** Yeni DMG'yi indirin ve Pi Bot'u Uygulamalar klasörüne sürükleyin; verileriniz korunur. macOS ardından Pi Bot'un anahtar zincirini kullanıp kullanamayacağını sorarsa **Her Zaman İzin Ver**'i seçin; aksi halde kayıtlı anahtarlar ve telefon bağlantısı okunamaz.
- **Windows:** SmartScreen görünürse **Ek bilgi › Yine de çalıştır**'a tıklayın. Windows ve Linux (AppImage) uygulama içinden güncellenir.

Tüm yükleyiciler bu depodan GitHub Actions ile derlenir ve doğrulama için `SHA256SUMS` sağlanır.

## Kaynaktan derleme

Gereksinimler: [`.nvmrc`](.nvmrc) dosyasındaki Node sürümü ve pnpm 12.

```sh
git clone https://github.com/pibotspace/PiBot.git
cd PiBot
nvm use
pnpm install
pnpm dev        # masaüstü uygulamasını geliştirme modunda başlat
```

Geliştirme verilerini kurulu bir Pi Bot'tan ayrı tutmak için `PIBOT_DATA_DIR` değişkenini ayarlayın. Diğer komutlar:

| Komut | Amaç |
|---|---|
| `pnpm check` | Frozen install, tür denetimi, lint, politika matrisi ve testler |
| `pnpm check:changed [base]` | Aynı denetimler yalnızca değişen kısımlarla sınırlı |
| `pnpm verify` | `check`, derleme, renderer duman testi ve uçtan uca kabul test paketleri |
| `pnpm build` | electron-vite derlemesi (yükleyici olmadan) |

## Depo yapısı

| Yol | İçerik |
|---|---|
| `apps/desktop` | Electron uygulaması (ana süreç, renderer, paketleme) |
| `apps/mobile` | Android uygulaması (React Native + Expo) |
| `apps/relay` | Telefon ve yürütücü bağlantıları için aktarıcı (Cloudflare Worker) |
| `apps/runner`, `apps/cli` | Başsız (headless) yürütücü ve komut satırı girişi |
| `apps/plugins` | Dahili eklentiler (MCP ve/veya beceriler) |
| `packages/teams/builtin` | Çevrimdışı kullanım için dahil edilen roller ve gruplar; tam rol kütüphanesi [pibot-roles](https://github.com/pibotspace/pibot-roles) deposundadır |
| `packages/*` | Beş katman halinde beyin ve yetenekleri; bkz. [AGENTS.md](AGENTS.md) |
| `docs/guide`, `docs/privacy` | Kullanıcı kılavuzu ve giden bağlantı notları |
| `tests`, `tools` | Uçtan uca test paketleri, sahte model ve geliştirme araçları |

Ajan çekirdeği [pi](https://github.com/earendil-works/pi)'dir, npm bağımlılığı olarak sabitlenmiştir ve yalnızca `packages/agent` içinde kullanılır. Beyin Electron'a bağımlı değildir, bu nedenle aynı kod başsız olarak da çalışır.

## Topluluk

Sorular sormak, Botlarınızın neler yaptığını paylaşmak ve yeni sürümlerden ilk siz haberdar olmak için Pi Bot Telegram grubuna katılın: [t.me/+zzEe3q-8QflkOTJl](https://t.me/+zzEe3q-8QflkOTJl)

## Katkıda bulunma

Sorun bildirimleri (issue) ve çekme istekleri (pull request) memnuniyetle karşılanır. Lütfen önce [CONTRIBUTING.md](CONTRIBUTING.md) dosyasını ve [AGENTS.md](AGENTS.md) içindeki kuralları okuyun; güvenlik sorunlarını herkese açık issue'larda değil, [SECURITY.md](SECURITY.md) dosyasında açıklandığı şekilde bildirin.

## Yıldız Geçmişi

<a href="https://www.star-history.com/#pibotspace/PiBot&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
  </picture>
</a>

## Lisans

[Apache License 2.0](LICENSE). Atıflar için [NOTICE](NOTICE) ve [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) dosyalarına bakın.
