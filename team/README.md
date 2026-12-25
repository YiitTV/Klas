# Klas ekip sunucusu

## Aşama 6 · Google Drive yedeği

1. Google Cloud’da proje oluşturun ve **Google Drive API**’yi etkinleştirin. OAuth izin ekranına yalnızca `https://www.googleapis.com/auth/drive.file` kapsamını ekleyin. İzin ekranı **Testing** durumundaysa yenileme jetonu yedi günde sona erer. Sürekli yedek için uygulamayı **In production** durumuna alın.
2. **Web application** türünde OAuth istemcisi açın. Sunucuda dönüş adresi `https://admin.<alan-adı>/hesap/drive/donus`. Yerelde `http://localhost:8080/hesap/drive/donus` adresini kaydedin. Yerel portu değiştirirseniz Google’daki adresi de değiştirin. Klas yerel dönüşü yönetim adresine aktarır ve oturumu orada denetler.
3. Hesap servisine `KLAS_GOOGLE_CLIENT_ID` ve `KLAS_GOOGLE_CLIENT_SECRET` veya `KLAS_GOOGLE_CLIENT_SECRET_FILE` verin. Dosya seçeneğini kullanırken kurulum dosyayı yalnızca hesap servisine bağlar. Mevcut Compose kurulumuna `google-drive.mjs`, `backup.mjs`, `backup-store.mjs` modüllerini de bağlayın. Yerelde ayarları `yerel.env` içinde yapın. Google sırrı tanımlıysa yerel ajan için diğer özel anahtarlarla aynı güven kuralı geçerlidir.
4. Yönetici hesabından **Drive bağlantısı kur** seçeneğini kullanın. Yenileme jetonu SQLite’ta şifreli saklanır. `KLAS_DATA/drive.key` ve veritabanı birlikte korunmalıdır. Bağlantıyı kesmek Drive’daki yedeklere dokunmaz.

Klas, kayıt ve geri dönüşlerden sonra üye dalını, kabulden sonra ana dalı GitHub’daki SHA üzerinden yedekler. **Güncel** klasöründe değişen dosyalar güncellenir ve GitHub’dan kaldırılanlar Drive çöp kutusuna taşınır. **Geçmiş** ZIP’leri normalde dal başına en fazla saatte bir, ayrıca her kabul ve geri dönüşte alınır. Normal ZIP’lerin son yedi günü saklanır. 7–90 günlük aralıkta günün son ZIP’i, daha eski kayıtlarda haftanın son ZIP’i saklanır. Kabul ve geri dönüş ZIP’leri korunur. **Yedeği doğrula** son ZIP’i indirir, kayıtlı dosyaların MD5 değerlerini karşılaştırır ve gerekli onarımları sıraya alır.

Yedek tek yönlüdür. GitHub’da zaten bulunan dosyalar yedeğe dahil olabilir. Geri yüklemek için **Geçmiş** klasöründen ZIP’i indirin, içeriğini yeni bir gizli GitHub deposuna ekleyin, Klas GitHub App’ini depoya kurun ve depoyu projeye bağlayın. Drive içeriğini doğrudan çalışan üye dalına kopyalamayın.

## Aşama 4 · Ortak GitHub projeleri

1. GitHub’da en az bir commit içeren, varsayılan dalı olan gizli bir depo oluşturun. İlk commit için **Add a README** seçeneğini işaretleyin. Klas GitHub App’ini yalnızca o depoya kurun.
2. App izinlerinde **Contents** ve **Pull requests** için **Read and write**, **Metadata** için **Read-only** seçin. Başka depo izni eklemeyin. Giriş için mevcut GitHub App ayarları da geçerlidir.
3. Hesap servisinde `KLAS_GITHUB_APP_ID` ve `KLAS_GITHUB_PRIVATE_KEY_FILE` ayarlayın. Özel anahtarı depo dışında, örneğin `/etc/klas/github-app.pem` altında saklayın. Compose üreticisi dosyayı yalnızca hesap servisine `/run/secrets/klas_github_app` olarak bağlar. Mevcut Compose kurulumunda üye anahtarlarını koruyun. `github-app.mjs`, `git-gateway.mjs`, `projects.mjs`, `workspace.mjs` ve `project-log.mjs` dosyalarını hesap servisine salt okunur ekleyin ve anahtar için aynı secret bağını kullanın.
4. Klas’ta **Projeler → GitHub deposu ve çalışma alanı** üzerinden `sahip/depo` adını ve sayısal depo kimliğini girin. Depo kimliğini depo sahibi kendi yetkili GitHub API görünümündeki `id` alanından alabilir. Klas bu değeri kurulum jetonunu baştan tek depoyla sınırlamak için kullanır. Ayırma işlemi GitHub’daki depoya ve onun dallarına dokunmaz.

Üye **Projeyi aç** ile `proje-<id>` çalışma alanını hazırlar. Docker’da bu klasör `/projects`, yerelde ev dizinindeki `klas-projeler` altındadır. **Kaydet** veya iki dakikalık otomatik kayıt üyenin `klas/u<slot>` dalına gönderir. Git’in değişiklik olarak bildirdiği gizli ve 50 MB üstü dosyalar atlanır. Önceden commit edilmiş içerik için bir geçmiş taraması yapılmaz.

**Kayıt geçmişini göster** üyenin dalındaki son 30 kaydı açar. **Bu hale dön** seçimi ayrı bir onay ister. Klas önce mevcut işi kaydeder ve ardından seçilen sürümü yeni bir commit olarak gönderir. Gizli ve izlenmeyen dosyalar korunur. Geri dönüşten önceki kayıt da geçmişten seçilebilir.

**Proje günlüğü** kayıtları, geri dönüşleri, depo işlemlerini, onayları, güncellemeleri ve görev durumu değişikliklerini gösterir. Kayda en fazla 500 karakterlik bir gerekçe ekleyebilirsiniz. Etkin üyeler tarih ve kişi süzgeçlerini kullanabilir ve sonuçları Markdown olarak indirebilir. Depo ayrıldığında günlük saklanır.

**Onaya gönder** üye dalından varsayılan dala bir PR açar. Yönetici sınırlı dosya ve satır farkını inceler. **Kabul et** yalnızca incelenen dal ucu hâlâ güncelse birleştirir. **Geri gönder** notu Klas’ta kalır. Üye **Güncellemeyi al** ile varsayılan dalı çalışma alanına birleştirir. Önce çalışma alanını kaydetmek gerekir.

Git geçidi 8090 portunu hesap servisi içinde kullanır. Kayıt komutu zorla gönderim kullanmaz. Geçit güncellemenin eski SHA’sının güncel dal ucuyla eşleşmesini, tek dal güncellemesini ve silme yasağını denetler. Yeni commit’in soy ağacını GitHub paketi almadan belirleyemez. Üye kendi Git komutuyla aynı güncel eski SHA’ya dayanan bir non-fast-forward gönderim deneyebilir. Kesin engel için GitHub’da `klas/u*` dallarına zorla gönderimi ve silmeyi yasaklayan dal kuralı koyun.

Yerelde sağlayıcı veya App anahtarı ayarlıysa ajan varsayılan olarak kapalıdır. `yerel.env` içinde `KLAS_YEREL_ANAHTARLI_AJAN=1` ayarı yalnızca etkin tek üyenin sayısal GitHub kimliği yöneticiyle aynıysa ajanı açar. Bu seçimle ajan, aynı işletim sistemi hesabının dosyalarına erişebilir.

## NVIDIA Build ile GLM-5.3 Flash

Bu sağlayıcı ayarı ana sohbetin **Klas** model profili ve özel yapay zekâ botları için kullanılır. Özel botlar proje notlarını ve görevleri sağlayıcıya gönderir. Özel botun son yanıtı SQLite veritabanında saklanır.

Profil `z-ai/glm-5.3-flash` modelini ve `https://integrate.api.nvidia.com/v1/chat/completions` adresini sabitler. Hesap servisi sağlayıcı anahtarını yalnızca üst sağlayıcıya giden Authorization başlığına ekler.

### Aşama 3 · Ana sohbet

- NVIDIA için aşağıdaki Compose ek dosyasını kullanın. OpenAI uyumlu başka bir sağlayıcı için hesap servisine `KLAS_BOT_URL` (tam chat completions adresi), `KLAS_BOT_MODEL` ve gerekiyorsa `KLAS_BOT_KEY_FILE` verin. Anahtar dosyasını yalnızca hesap kapsayıcısına bağlayın.
- Yeni kurulumda güncel `team/setup.mjs` dosyası iç geçidi hazırlar. Mevcut kurulumda `KLAS_KEYS` değerlerini koruyun. Hesap servisine `../llm.mjs:/app/llm.mjs:ro` ve `../agent-model.mjs:/app/agent-model.mjs:ro` bağlarını ekleyip servisi yenileyin. 8090 portunu yayımlamayın. Ajanlar bu porta `http://accounts:8090/v1` üzerinden erişir.
- Etkin üyeler için **Klas** profili otomatik eklenir. Başka bir profil etkinse **Klas** profilini sohbetin model seçicisinden seçin. Hesap sayfası yapılandırma durumunu ve günlük kullanımı gösterir. Haftalık özette sağlayıcının bildirdiği token toplamları yer alır. Günlük istek sınırını `KLAS_MODEL_DAILY_REQUESTS` ile değiştirebilirsiniz. Varsayılan sınır üye başına 300 istektir.
- Yerel model geçidi `127.0.0.1:8090` üzerinde çalışır. Anahtarsız bir yerel sağlayıcıyla sohbet denenebilir. Hesap servisi ile ajan aynı işletim sistemi hesabını paylaştığı için sağlayıcı anahtarı ayarlandığında yerel başlatıcı ajansız açılır. Anahtarlı sohbet için ayrı kapsayıcılı kurulumu kullanın.

### Anahtarsız doğrulama

Depo kökünde Node.js 24 ile `node --test --test-concurrency=1 team/check.mjs team/check-plan.mjs` çalıştırın. Test geçici bir veritabanı ve yalnızca 127.0.0.1 üzerinde dinleyen bir sağlayıcı kullanır. NVIDIA hesabı, model yetkisi, kota ve gerçek yanıt kalitesi bu testin dışında kalır.

### Sunucuda etkinleştirme

1. Aşağıdaki ekip kurulumunu tamamlayın. Mevcut kurulumda `team/setup.mjs` komutunu tekrarlamayın. Önce etkin zamanlamaları gözden geçirin. Bağlantı açılınca botlar otomatik çağrı yapabilir.
2. [NVIDIA Build](https://build.nvidia.com/z-ai/glm-5-3-flash) üzerinden modele erişimi kontrol edin ve Klas için ayrı bir anahtar oluşturun. Anahtarı Git, sohbet, Sites, ekran görüntüsü veya komut satırı argümanlarına koymayın.
3. Linux sunucusunda Bash ile aşağıdaki komutları çalıştırın. Gizli giriş istemine yalnızca anahtarı yapıştırın. Dosya depo dışında, yalnızca root tarafından okunabilecek şekilde oluşturulur. İlk kurulumda mevcut dosyanın üzerine yazılmaz.

```bash
sudo install -d -m 700 /etc/klas
sudo bash -c '
  set -euC
  umask 077
  read -rs -p "NVIDIA anahtarı (gizli) " token
  echo
  test -n "$token"
  printf "%s" "$token" > /etc/klas/nvidia.key
'
```

4. Klas depo kökünde çalıştırın. İlk Compose dosyası yol çözümleme için önce gelmelidir. Ek dosya anahtarı yalnızca hesap servisine bağlar.

```bash
sudo docker compose -f team/runtime/compose.json -f team/nvidia.compose.json config --quiet
sudo docker compose -f team/runtime/compose.json -f team/nvidia.compose.json up -d --no-deps --force-recreate accounts
```

5. Üye hesabında **Botlar → Bot oluştur → Özel yapay zekâ** seçin. Örnek bir proje, `glm` adı ve “Soruyu tek cümlede yanıtla” talimatıyla kaydedin. İlk denemede **Yalnızca çağrılınca** seçin. Ekip sohbetinde `@glm Bu projenin amacı ne?` yazın. Bu adım gerçek API kullanımı oluşturur.

Sonraki dağıtımlarda iki Compose dosyasını birlikte kullanın. Anahtar sızarsa NVIDIA panelinde iptal edin. Yeni anahtarı aynı izinlerle yerleştirip hesap servisini yeniden oluşturun. Bağlantıyı kapatmak için botları duraklatın ve başka model değişkenleri tanımlı olmadığından emin olarak yalnızca ilk Compose dosyasıyla hesap servisini yeniden oluşturun.

## Proje botları

Ekip sohbetindeki cihaz botu komutunu kopyalayıp Windows uygulamasındaki sohbete yapıştırın. Örneğin `@dot /pc oyun` yerel kısayolu onaya sunar. Tarayıcıdan bilgisayara doğrudan erişim yoktur.

Hesap → Botlar bölümünde bir proje seçip bot oluşturun. Plan ve haftalık görev raporu model gerektirmez. Üyeler kendi görevlerini, yönetici tüm görevleri özetler. Her hesabın botları ve son yanıtları özeldir. Ekip sohbetinde mesajın başına `@dot` yazın. Yanıt ayrı bir pencerede görünür. Ana ajana aktarılmaz. Soruları yalnızca özel yapay zekâ botları yorumlar.

İsteğe bağlı model için Compose ortamında `KLAS_BOT_URL` (OpenAI uyumlu tam HTTPS chat/completions adresi), `KLAS_BOT_MODEL` ve gerekiyorsa `KLAS_BOT_KEY` tanımlayın. Anahtarı depoya eklemeyin. Proje notları ve görevler sağlayıcıya gönderilir. Hesap başına 12 bot ve İstanbul gününde 30 model çağrısı vardır.

Hesap servisi yaklaşık 30 saniyede bir kontrol eder. Kapanırsa aynı gün kaçırılan saatleri açılışta işler. Önceki günleri tekrar çalıştırmaz. Yarım kalan çalışmayı elle başlatabilirsiniz. Bilgisayar botları yalnızca hatırlatma kaydeder. Yerel işlem için güncel masaüstü uygulamasında `/pc ekle oyun` ile kaydedilmiş kısayol ve kullanıcı onayı gerekir.


Bu kurulum web sürümü içindir. Tek yönetici üye davet eder ve her üyenin mevcut sohbetlerindeki kullanıcı ve ajan metinlerini okuyabilir. Yönetim ekranı üye adına mesaj göndermez, terminal açmaz ve model anahtarlarını listelemez. Sohbetlere yazılan gizli bilgiler yönetici tarafından okunabilir. Silinmiş mesajlar, dosya ekleri ve araç günlükleri yönetici arşivine kopyalanmaz.

## Kurulum

Linux üzerinde Node.js 24, Docker Engine ve Compose eklentisi gerekir. Örnekteki alan adını kendi alan adınızla değiştirin. DNS kayıtları olarak admin.klas.example.org ve u1.klas.example.org ile u5.klas.example.org arasındaki üye adreslerini sunucuya yönlendirin. Yalnızca 80 ve 443 numaralı web portlarını açın. Ekip kurulumunda üye sunucularının 8000 portunu dışarı açmayın.

Depo kökünde çalıştırın.

```sh
node scripts/docker-build.mjs --tag klas:team
node team/setup.mjs klas.example.org 5
docker compose -f team/runtime/compose.json up -d
```

## GitHub App ayarları

1. GitHub ayarlarında yeni bir **GitHub App** oluşturun. Bir ad verin ve ana sayfa adresi olarak Klas yönetim adresini yazın.
2. Dönüş adresini yönetim adresinin sonuna /hesap/github/donus ekleyerek oluşturun. Yerel adres http://admin.localhost:8080/hesap/github/donus.
3. Webhook’u kapatın. Bu aşamada ek depo, kuruluş veya hesap izni vermeyin.
4. Uygulamanın Client ID değerini `KLAS_GITHUB_CLIENT_ID` ile verin. Client Secret değerini yalnızca yerelde `.klas-yerel/yerel.env` dosyasına `KLAS_GITHUB_CLIENT_SECRET` olarak yazın. Sunucuda sırrı korumalı bir dosyada tutun. Dosyayı hesap kapsayıcısına salt okunur bağlayıp kapsayıcı içindeki yolunu `KLAS_GITHUB_CLIENT_SECRET_FILE` ile belirtin.
5. https://api.github.com/users/<ad> adresindeki sayısal id alanını `KLAS_ADMIN_GITHUB_ID` olarak ayarlayın. GitHub kullanıcı adı değişse de Klas üyeliği sayısal kimliğe bağlı kalır.

Yönetim panelinden GitHub kullanıcı adını ekleyin ve görünen üye bağlantısını paylaşın. İlk girişten önce daveti silebilirsiniz. Daha sonra erişimi kapatabilir ve yeniden açabilirsiniz. Kapatınca mevcut oturumlar geçersiz olur. Üye verisi ve çalışma alanı saklanır.

## Bilgisayarda deneme

Depo kökünde `npm run klas:yerel` komutunu çalıştırın. İlk açılış `.klas-yerel/yerel.env` şablonunu oluşturur. Ayarları doldurup Klas’ı yeniden başlatın. Yönetim adresinde GitHub ile giriş yapın. Tek üye slotunu kendiniz için kullanmak isterseniz **Kendime çalışma alanı aç** düğmesini seçin.

- Yönetim adresi http://admin.localhost:8080/hesap, üye adresi http://u1.localhost:8080/hesap.
- Ajanı açmadan hesap ekranlarını denemek için `npm run klas:yerel -- --ajansiz` kullanın. Derleme bulunmuyorsa Klas bu modda açılır.
- Veri klasörünü `KLAS_LOCAL_DIR`, portu `KLAS_LOCAL_PORT` ile değiştirebilirsiniz. Eski hesap şeması bulunan dosyaya dokunulmaz. GitHub girişi için yeni bir veri klasörü kullanın.
- Ajan Docker olmadan çalıştığında bilgisayarınızdaki dosyalara erişebilir ve komut çalıştırabilir. Tanımadığınız kişileri davet etmeyin.

## Acil yönetici girişi

Yerelde `node team/local.mjs --acil` çalıştırın. Sunucuda hesap kapsayıcısı içinde `node server.mjs acil` çalıştırın. Komut 15 dakika geçerli, tek kullanımlık bir kod üretir. Kodu sadece yönetim adresindeki /hesap/acil formuna girin. Yeni kod önceki kodu geçersiz kılar.

## Projeler ve haftalık özet

**Hesabım → Projeler** sayfasında yönetici proje amacını, doğrulanmış kararları ve referans dosyalarını kaydeder. Paylaşılan plan ve görev notları bütün üyelerce okunabilir. Özel sohbetler plana kopyalanmaz. Yönetici görev dağıtır, sorumlu üye veya yönetici durumu ve notu günceller. Bekleyen işlerde neden belirtilir.

Üye, proje veya görev altındaki **Ajanın göreceği bilgiler → Sohbete taşı** ile güncel proje notlarını ilk mesaj olarak hazırlar. Taslak düzenlenebilir ve kendiliğinden gönderilmez. Bu işlem dosyaları yüklemez. Önceden açılmış veya plan dışında başlatılmış sohbetler değişmez.

**Haftalık özet** İstanbul saatinde pazartesi başlar. Yönetici tüm üyeleri, üyeler yalnızca kendi verilerini görür. Mevcut sohbet geçmişinden kullanıcı mesajları, ajan yanıtları, aktif sohbetler ve günler hesaplanır. Son durumu tamamlanmış görevler bitiş haftasına yazılır. Bunlar maliyet veya token sayıları değildir. Üye başına 100 istek ya da 12 saniyelik sınır aşılırsa eksik toplam yerine uyarı gösterilir.

**Cihazlarım** yeni girişlerden itibaren tarayıcı oturumlarını gösterir. Diğer oturumlar kapatılabilir. Önceki sürümün açık oturumları süreleri dolana kadar listelenmeyebilir.

Mevcut kurulumları güncellerken `team/runtime/compose.json` içindeki accounts servisinin salt okunur dosya bağlamalarına board.mjs, plan.mjs ve weekly.mjs dosyalarını server.mjs ile aynı biçimde ekleyin. Anahtarları ve birimleri koruyun.

## İşletim

- Her üye için ayrı ağ, kalıcı proje ve ayar dizinleri, erişim anahtarı ve ajan süreci oluşturulur. Docker soketi paylaşılmaz. Yönetici hesabı yalnızca yönetim paneline girer. Yönetici kod yazmak isterse ayrı bir üye hesabı açabilir.
- Beş üye için beş süreç başlar. Her birine en fazla 2304 MiB ve 1,5 CPU tanımlıdır. Ağır testleri GitHub’da çalıştırın. 9Router ve model sağlayıcısını ayrıca yapılandırın.
- `team/runtime` içindeki anahtarları ve hesap veritabanını koruyun. Güncellemelerde kurulum komutunu tekrarlamayın. Yeni imajı oluşturup Compose ile yeniden başlatın. Durdururken veri birimlerini silmeyin. Hesapları, proje ve ayar birimlerini birlikte yedekleyin. Üye numaralarını başka kişilere atamayın.
- Eski tek kullanıcılı sohbetler otomatik dağıtılmaz. Bu düzen tarayıcıda ayrı HTTPS adresleri kullanır. Sites demosu, kişisel masaüstü ve doğrudan çalışan `npm run klas` bu giriş katmanını kullanmaz.
- Testler için `node --test team/check.mjs` çalıştırın. Docker bulunan makinede `node team/check-stack.mjs` geçici iki örnek ajan ve gerçek Caddy üzerinden oturum sınırlarını sınar. Üretim verilerinden önce gerçek ajanlarla iki hesap arasında ayrıca kontrol yapın.

