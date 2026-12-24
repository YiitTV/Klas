# Klas kurulumu

Klas, [OpenHands Agent Canvas](https://github.com/OpenHands/OpenHands) (MIT) üzerine kurulu, küçük ekipler için ortak yapay zeka çalışma alanıdır. OpenHands ekibiyle bağlantısı yoktur.

## Bilgisayarda çalıştırma

Gerekenler: Node.js 24+, [uv](https://docs.astral.sh/uv/getting-started/installation/), Git.

```powershell
git clone --branch klas-uyarlama https://github.com/YiitTV/Klas.git
cd Klas
npm ci
npm run build
npm run klas
```

Tarayıcıda `http://localhost:8000` adresini açın. İlk açılış, Python paketleri indiği için birkaç dakika sürebilir.

> **Dikkat:** Docker olmadan çalışırken yapay zeka bu bilgisayardaki dosyalara erişebilir ve komut çalıştırabilir.

## 9Router ile kullanma

[9Router](https://github.com/decolua/9router) OpenAI uyumlu tek bir adres sunar. Klas'ta **Ajanlar → LLM profili → Gelişmiş** bölümüne şunları girin:

| Alan | Değer |
| --- | --- |
| Model | `openai/` + 9Router panelindeki model adı |
| Base URL | `http://localhost:20128/v1` |
| API anahtarı | 9Router panelinden alınan anahtar |

- `localhost`, Klas'ın çalıştığı makinedir. Klas Docker içindeyse 9Router'ın kapsayıcı adresini yazın.
- 9Router'ın varsayılan parolası `123456`'dır. Sunucuda ilk açılıştan önce `INITIAL_PASSWORD` ve `REQUIRE_API_KEY=true` ayarlayın; 20128 portunu internete açmayın.

## Sunucuda

Birden fazla kullanıcı için [ekip kurulumu](../team/README.md) ile başlayın. Her üyeye ayrı çalışma ortamı açılır. Aşağıdaki tek anahtarlı kurulum kişisel kullanım içindir.

Sunucudaki sohbeti Windows uygulamasında kullanmak için **Sunucuları yönet → Sunucu ekle** ile kendi Klas sunucunuza bağlanın. Sohbeti o bağlantıda başlatın. Model sağlayıcısı, 9Router ve çalışma dosyaları da sunucudan erişilebilir olmalı. Masaüstünü kapattığınızda sunucudaki çalışan görev devam edebilir. Sunucu yeniden başlatıldığında yarım kalan bir görevin otomatik sürdürülmesi garanti edilmez.

## Aynı sohbette Windows kısayolları

Windows masaüstü uygulamasında mesaj kutusuna `/pc` yazıp gönderin. Tarayıcı ve Sites sürümlerinde bilgisayar erişimi yoktur. Yerel işlemler sohbet sunucusuna gönderilmez ve sohbet geçmişine kaydedilmez. Ajan bilgisayarı uzaktan yönetemez.

| Mesaj | Bilgisayarda olan |
| --- | --- |
| `/pc ekle oyun` | Dosya seçicisinden bir oyun seçin ve kaydı onaylayın. |
| `Oyunu aç` | Seçtiğiniz oyunun tam yolunu kontrol edip çalıştırın. |
| `CMD aç` | Komut İstemi penceresi açılır. |
| `/pc ekle test` | Kendi hazırladığınız .cmd veya .bat dosyasını seçin. |
| `/pc test` | Kayıtlı dosya onayınızla çalışır. |
| `/pc sil test` | Yalnızca kısayol kaldırılır. |

Kısayollar bu Windows profilinde saklanır. Her çalıştırmada dosya yolunu ve betiğin güncel içeriğini kontrol edin. Ortak depoda başkalarının değiştirebildiği betikleri bağlamayın. Komut satırına sohbetten bağımsız parametre aktarılamaz. Bilgisayar kapalıyken yerel istekler sıraya alınmaz.

## Sunucu erişimi

[SELF_HOSTING.md](./SELF_HOSTING.md) adımlarını izleyin, `npx @openhands/agent-canvas --public` yerine bu depoda `npm run klas -- --public` çalıştırın. `LOCAL_BACKEND_API_KEY` ekibin ortak giriş anahtarıdır: bu anahtarı bilen herkes sunucuda komut çalıştırabilir.

## OpenHands'ten farklar

- Klas adı, logosu ve teması; varsayılan dil Türkçe
- Kullanım verisi gönderimi kapalı. Açmak için `VITE_DO_NOT_TRACK=0` ile derleyip başlatın.
- Kullanıcı klasöründe `ı`, `ş`, `ğ` gibi harfler varken Windows'ta açılmama hatası düzeltildi
- Güncelleme denetimi bu depoya bakar
