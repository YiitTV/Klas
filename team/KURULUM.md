# Klas’ı Ubuntu 24.04 sunucuya kur

## 1. Sunucuyu hazırla

4–6 vCPU, 16 GB RAM ve 100 GB disk iyi bir başlangıçtır. Ubuntu 24.04 seç ve sağlayıcının panelinden dış IP adresini al. SSH ile bağlan. Sağlayıcı güvenlik duvarında SSH’ı kendi IP adresine, TCP 80 ve 443’ü web erişimine aç. 8000, 8080 ve 8090’ı internete açma.

Ubuntu paketlerinden Docker Engine, Compose v2, Git ve yardımcı araçları kur.

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2 git curl ca-certificates iproute2 xz-utils
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

SSH bağlantısını kapatıp yeniden aç. Docker grubu sunucuda yönetici düzeyinde yetki verir. Bu gruba ekip üyelerini ekleme. `docker compose version` ile Compose’u doğrula.

Sunucuda Node.js 24 yoksa [Node.js indirme sayfasından](https://nodejs.org/en/download) Linux’a uygun Node.js 24 paketini kur. Ubuntu x86-64 ve ARM64 için şu örnek resmi arşivi indirip sağlama toplamını kontrol eder.

```bash
(
  set -eu
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) echo "Bu örnek x86-64 ve ARM64 içindir."; exit 1 ;;
  esac
  version=v24.22.1
  archive="node-${version}-linux-${arch}.tar.xz"
  cd "$(mktemp -d)"
  curl -fSLO "https://nodejs.org/dist/$version/$archive"
  curl -fSLO "https://nodejs.org/dist/$version/SHASUMS256.txt"
  grep -F "  $archive" SHASUMS256.txt | sha256sum -c -
  sudo tar -xJf "$archive" -C /opt
  sudo ln -s "/opt/node-${version}-linux-${arch}/bin/node" /usr/local/bin/node
)
node --version
```

`node --version` çıktısı `v24` ile başlamalı. Bu kurulum masaüstü uygulaması gerektirmez.

```bash
git clone --branch klas-uyarlama https://github.com/YiitTV/Klas.git klas
cd klas
```

Depo gizliyse kendi yetkili GitHub erişiminle klonla. Kimlik bilgilerini depo adresine yazma.

## 2. DNS’i gir

Örnek ana alan adı `klas.ornek.org`. DNS panelinde `admin.klas.ornek.org` ve kullanacağın üye sayısına göre `u1.klas.ornek.org` ile `u5.klas.ornek.org` arasındaki adresler için sunucunun dış IPv4 adresine A kaydı ekle. IPv6 kullanıyorsan doğru AAAA kaydını da ekle. Eski bir sunucuya giden AAAA kaydını kaldır. Caddy sertifikayı 80 ve 443 erişilebilir olduğunda alır.

## 3. GitHub App’i oluştur

GitHub **Settings → Developer settings → GitHub Apps → New GitHub App** bölümünü aç. Ana sayfa adresini `https://admin.klas.ornek.org`, dönüş adresini `https://admin.klas.ornek.org/hesap/github/donus` yap. Webhook’u kapat.

Depo izinleri olarak **Contents** ve **Pull requests** için **Read and write**, **Metadata** için **Read-only** seç. App ID, Client ID ve Client Secret değerlerini not et. **Generate a private key** ile PEM dosyası oluştur. Dosyayı güvenli bir kanalla sunucuya aktar ve yalnızca kendi kullanıcının okuyabilmesini sağla. Sihirbaz dosyanın yolunu isteyecek.

Ortak proje için ilk commit’i olan gizli bir depo aç. GitHub’da **Add a README** işaretlemek yeterli. Klas App’ini yalnızca bu depoya kur. Depo kurallarında `klas/u*` adına uyan dallarda zorla gönderimi ve silmeyi kapat. Ana dala geçişi PR ile sınırla. Klas geçidi eski dal ucunu doğrular. GitHub dal kuralı zorla gönderime karşı ayrıca gereklidir.

Ücretsiz GitHub hesaplarında gizli depolarda dal kuralları uygulanmaz. Bunun için GitHub Pro gerekir. Öğrenciler [GitHub Education](https://education.github.com/pack) üzerinden Pro'yu ücretsiz alabilir. Kural olmadan da Klas çalışır, ancak bir üyenin kendi dalındaki geçmişi zorla değiştirmesi kesin olarak engellenmez.

## 4. Model ve isteğe bağlı Drive ayarları

[NVIDIA Build](https://build.nvidia.com/) üzerinden GLM-5.3 Flash için bir anahtar oluştur. Anahtarı sihirbazın gizli istemine yaz.

Drive yedeği istersen Google Cloud’da bir proje aç, **Google Drive API**’yi etkinleştir ve OAuth izin ekranına yalnızca `https://www.googleapis.com/auth/drive.file` kapsamını ekle. **Web application** istemcisi oluştur. Dönüş adresi `https://admin.klas.ornek.org/hesap/drive/donus`. Yerel kullanımda ayrı izinli adres `http://localhost:8080/hesap/drive/donus`. İzin ekranı **Testing** durumundaysa yenileme jetonu yedi günde sona erer. Sürekli yedek için **In production** durumuna al. İstemci bilgilerini sihirbaza gir veya boş bırakıp sonra ekle.

## 5. Sihirbaz ve başlatma

Depo kökünde önce denetimleri ve ayarları tamamla. Ardından ajan imajını oluşturup servisleri aç.

```bash
node team/kur.mjs
node scripts/docker-build.mjs --tag klas:team
docker compose -f team/runtime/compose.json up -d --wait
```

Sihirbaz sırları `team/runtime/secrets/` altında 0600 olarak saklar. `team/runtime/` klasörünü Git’e, sohbete veya ekran görüntüsüne koyma. Aynı sihirbazı tekrar çalıştırarak eksik Google bilgilerini gir veya üye ekle. Mevcut üye anahtarları ve veri birimleri korunur. Bir üyeyi çıkarmak için panelden erişimini kapat.

Ajan başına varsayılan sınırlar 2048 MiB RAM, 2 CPU ve 512 süreçtir. Bunlar üst sınırlardır. Beş ajan aynı anda ağır işler yaparsa 4–6 vCPU’da yavaşlama görülebilir. Docker sağlık durumu için `docker compose -f team/runtime/compose.json ps` kullan. İç model servisinin `/saglik` adresi sadece kısa bir hazır olma yanıtı verir.

### Sunucu ağına son kontrol

Her ajan farklı bir Docker köprü ağına bağlıdır ve diğer ajanların servis adlarını paylaşmaz. Hesap servisi ve Caddy bu ağlara bağlıdır. Varsayılan Compose köprüleri bulut sağlayıcısının meta veri servisine veya sunucunun başka hizmetlerine giden trafiği tek başına engellemez.

Sağlayıcı panelinde meta veri hizmetini devre dışı bırakabiliyorsan kapat. Yapamıyorsan ajanları davet etmeden önce Docker’ın **forward** trafiğinde `169.254.169.254` adresini engelle. Docker iptables arka ucuyla çalışıyorsa ve `DOCKER-USER` zinciri varsa bir yönetici `sudo iptables -I DOCKER-USER 1 -d 169.254.169.254 -j DROP` kuralını uygulayabilir. Kuralı sunucunun güvenlik duvarı düzenine uygun biçimde kalıcı yap. nftables arka ucunda bu zinciri varsayma. Sağlayıcının IPv6 meta veri adresi varsa onu da engelle. Her ajan kapsayıcısından meta veri adresine ve diğer ajanın IP’sine doğrudan bağlantının başarısız olduğunu kontrol et. SSH erişimini sağlayan kurallara dokunma.

## 6. İlk giriş ve iki hesapla deneme

`https://admin.klas.ornek.org/hesap` adresini aç. Sihirbazda belirttiğin GitHub hesabıyla giriş yap. **Hesaplar** bölümünden bir ekip üyesinin GitHub adını ekle ve gösterilen `u1` bağlantısını ona ver.

Yönetici ve üyeyi ayrı tarayıcı profillerinde aç. Üye kendi sohbetinde örnek veriyle kısa bir mesaj yazsın. Yönetici üyeyi seçip mesajı salt okunur görsün. Ayrı bir ikinci üye eklediysen ikinci profil, ilk üyenin sohbet URL’sini kendi hesabıyla açamasın. Giriş yapmadan üye adresi açıldığında giriş sayfası görünmeli. Ardından üye erişimini kapatıp eski oturumun yeni istek yapamadığını kontrol et. Var olan açık WebSocket anında kopmayabilir.

Gerçek proje verisini yüklemeden önce onay akışını ve bir örnek Drive yedeğini dene. GitHub deposunun sayısal kimliği GitHub’ın depo API yanıtındaki `id` alanıdır.

## Masaüstü uygulaması

**Windows.** GitHub Actions çalışmasındaki `klas-windows` paketini indir ve
`Klas-Setup-*.exe` dosyasını aç. Kurulum dosyası imzasız olduğu için
SmartScreen uyarısı çıkabilir. Dosyayı projenin kendi Actions sayfasından indir.

**Linux (x64).** Actions çalışmasındaki `klas-linux` paketinden Ubuntu için
`Klas-*-linux-x64.deb` dosyasını indir. Dosyanın bulunduğu klasörde
`sudo apt install ./Klas-*-linux-x64.deb` çalıştırıp uygulama menüsünden
Klas'ı aç. AppImage alternatif olarak dosya özelliklerinden çalıştırma izni
verilerek açılır. Ubuntu 24.04'te kullanıcı ad alanı kısıtları AppImage'ın
Chromium sandbox'ını başlatmasını engelleyebilir. Bu sistemde deb paketini kullan.

İlk açılışta **Ekip sunucusuna bağlan** seçeneğine sana verilen HTTPS adresini
gir. Örneğin `u1.klas.ornek.org` üye alanını, `admin.klas.ornek.org` yönetim
panelini açar. Kök alan adı ilk üye alanını açar. **Bağlantıyı değiştir** menü
öğesiyle seçimi değiştirebilirsin. Drive bağlantısını sistem tarayıcısında
yönetici hesabıyla tamamla.

Bilgisayar kısayolunu **Bu bilgisayarda çalıştır** modunda
`/pc ekle oyun` ile dosya seçerek ekle. Üye sohbetinde `/pc oyun` yazıp
yerel onay penceresini kullan. Windows'ta `/pc cmd`, Linux'ta
`/pc terminal` yerel terminali açar. Linux kısayolları çalıştırma izni olan
normal dosyaları destekler.

## SQLite yedeği ve geri yükleme

Bu komutu depo kökünden çalıştır. `/var/backups/klas` yerine sunucuda ayrı ve korumalı bir yedek konumu kullanabilirsin.

```bash
sudo install -d -m 700 /var/backups/klas
docker compose -f team/runtime/compose.json run --rm --no-deps \
  -v /var/backups/klas:/yedek accounts node veri-yedek.mjs /yedek
```

Araç çalışan SQLite’dan tutarlı bir kopya alır, bütünlüğünü denetler ve son 14 kopyayı tutar. Kopya şifreli Drive yenileme jetonunu içerir. `drive.key` anahtarını farklı, korumalı bir konumda sakla. SQLite yedeği ajanların proje, sohbet ve ayar birimlerini içermez. Bu birimleri ayrıca yedekle.

Geri yüklemeden önce şimdiki verinin bir kopyasını al. Geri dönmek istediğin yedeğin dosya adını belirle ve hesap servisini durdur.

```bash
docker compose -f team/runtime/compose.json stop accounts
docker compose -f team/runtime/compose.json run --rm --no-deps \
  -v /var/backups/klas:/yedek:ro accounts sh
```

Açılan kapsayıcı kabuğunda aşağıdaki örnekte `YEDEK_ADI.sqlite` kısmını gerçek dosya adıyla değiştir. Önce yeni kopyayı hazırla. Sonra çalışan veritabanını ve yan dosyalarını geri dönüş klasörüne taşı.

```sh
set -eu
install -m 600 /yedek/YEDEK_ADI.sqlite /data/klas.sqlite.restore
saved=$(mktemp -d /data/onceki-veri.XXXXXXXX)
for name in klas.sqlite klas.sqlite-wal klas.sqlite-shm klas.sqlite-journal; do
  if [ -f "/data/$name" ]; then mv "/data/$name" "$saved/"; fi
done
mv /data/klas.sqlite.restore /data/klas.sqlite
exit
```

`docker compose -f team/runtime/compose.json up -d --wait` ile hesabı yeniden aç. Drive anahtarı eşleşmiyorsa Drive bağlantısını yeniden kur. Eski dosyaları yeni kurulum doğrulanana kadar sakla.

## Güncelle ve geri dön

**Güncelle:** Önce SQLite ve ajan birimlerinin yedeğini al. `git rev-parse HEAD` çıktısını sakla. Çalışan `klas:team` imajını `docker image tag klas:team klas:rollback` ile sakla. Mevcut `compose.json` ve `Caddyfile` dosyalarını aynı korumalı `team/runtime/` içinde ayrı adla kopyala. Daha sonra `git pull --ff-only`, `node team/kur.mjs`, `node scripts/docker-build.mjs --tag klas:team` ve `docker compose -f team/runtime/compose.json up -d --wait` çalıştır. Sihirbazın değerlerini korumak için istemleri boş bırak.

**Geri dön:** `docker compose -f team/runtime/compose.json stop` ile servisleri durdur. Kaydettiğin commit’i temiz çalışma ağacında `git switch --detach <önceki-commit>` ile aç. Sakladığın Compose ve Caddyfile’ı özgün konumlarına geri koy. `docker image tag klas:rollback klas:team` ardından `docker compose -f team/runtime/compose.json up -d --wait` çalıştır. Eski sürüm yeni SQLite şemasıyla çalışmıyorsa, güncelleme öncesi SQLite yedeğini yukarıdaki yöntemle geri yükle. Bu durumda yedekten sonraki hesap değişiklikleri geri alınır. Güncelleme ve geri dönüş için `down -v` veya `docker volume rm` kullanma.
