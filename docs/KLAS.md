# Klas kurulumu

Klas, [OpenHands Agent Canvas](https://github.com/OpenHands/OpenHands) (MIT) üzerine kurulu, küçük ekipler için ortak yapay zeka çalışma alanıdır. OpenHands ekibiyle bağlantısı yoktur.

## Bilgisayarda çalıştırma

Gerekenler: Node.js 24+, [uv](https://docs.astral.sh/uv/getting-started/installation/), Git.

```powershell
git clone https://github.com/YiitTV/Klas.git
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

[SELF_HOSTING.md](./SELF_HOSTING.md) adımlarını izleyin, `npx @openhands/agent-canvas --public` yerine bu depoda `npm run klas -- --public` çalıştırın. `LOCAL_BACKEND_API_KEY` ekibin ortak giriş anahtarıdır: bu anahtarı bilen herkes sunucuda komut çalıştırabilir.

## OpenHands'ten farklar

- Klas adı, logosu ve teması; varsayılan dil Türkçe
- Kullanım verisi gönderimi kapalı. Açmak için `VITE_DO_NOT_TRACK=0` ile derleyip başlatın.
- Kullanıcı klasöründe `ı`, `ş`, `ğ` gibi harfler varken Windows'ta açılmama hatası düzeltildi
- Güncelleme denetimi bu depoya bakar
