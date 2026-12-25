# Klas ekip sunucusu

[Ubuntu sunucu kurulumu, güvenlik duvarı, yedek ve güncelleme adımları](KURULUM.md)

## Google Drive yedeği

Sunucu OAuth adımları için [kurulum kılavuzunu](KURULUM.md#4-model-ve-isteğe-bağlı-drive-ayarları) kullanın.

Klas, kayıt ve geri dönüşlerden sonra üye dalını, kabulden sonra ana dalı GitHub’daki SHA üzerinden yedekler. **Güncel** klasöründe değişen dosyalar güncellenir ve GitHub’dan kaldırılanlar Drive çöp kutusuna taşınır. **Geçmiş** ZIP’leri normalde dal başına en fazla saatte bir, ayrıca her kabul ve geri dönüşte alınır. Normal ZIP’lerin son yedi günü saklanır. 7–90 günlük aralıkta günün son ZIP’i, daha eski kayıtlarda haftanın son ZIP’i saklanır. Kabul ve geri dönüş ZIP’leri korunur. **Yedeği doğrula** son ZIP’i indirir, kayıtlı dosyaların MD5 değerlerini karşılaştırır ve gerekli onarımları sıraya alır.

Yedek tek yönlüdür. GitHub’da zaten bulunan dosyalar yedeğe dahil olabilir. Geri yüklemek için **Geçmiş** klasöründen ZIP’i indirin, içeriğini yeni bir gizli GitHub deposuna ekleyin, Klas GitHub App’ini depoya kurun ve depoyu projeye bağlayın. Drive içeriğini doğrudan çalışan üye dalına kopyalamayın.

## Ortak GitHub projeleri

**Projeler → GitHub deposu ve çalışma alanı** bölümünde gizli deponun `sahip/depo` adını ve sayısal kimliğini girin. Depoyu ayırmak GitHub’daki depoya veya dallara dokunmaz.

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

- Sunucuda NVIDIA ayarları için [kurulum sihirbazını](KURULUM.md#5-sihirbaz-ve-başlatma) kullanın.
- Etkin üyeler için **Klas** profili otomatik eklenir. Başka bir profil etkinse **Klas** profilini sohbetin model seçicisinden seçin. Hesap sayfası yapılandırma durumunu ve günlük kullanımı gösterir. Haftalık özette sağlayıcının bildirdiği token toplamları yer alır. Günlük istek sınırını `KLAS_MODEL_DAILY_REQUESTS` ile değiştirebilirsiniz. Varsayılan sınır üye başına 300 istektir.
- Yerel model geçidi `127.0.0.1:8090` üzerinde çalışır. Anahtarsız bir yerel sağlayıcıyla sohbet denenebilir. Hesap servisi ile ajan aynı işletim sistemi hesabını paylaştığı için sağlayıcı anahtarı ayarlandığında yerel başlatıcı ajansız açılır. Anahtarlı sohbet için ayrı kapsayıcılı kurulumu kullanın.

### Anahtarsız doğrulama

Depo kökünde Node.js 24 ile `node --test --test-concurrency=1 team/check.mjs team/check-plan.mjs` çalıştırın. Test geçici bir veritabanı ve yalnızca 127.0.0.1 üzerinde dinleyen bir sağlayıcı kullanır. NVIDIA hesabı, model yetkisi, kota ve gerçek yanıt kalitesi bu testin dışında kalır.

## Proje botları

Ekip sohbetindeki cihaz botu komutunu kopyalayıp Windows uygulamasındaki sohbete yapıştırın. Örneğin `@dot /pc oyun` yerel kısayolu onaya sunar. Tarayıcıdan bilgisayara doğrudan erişim yoktur.

Hesap → Botlar bölümünde bir proje seçip bot oluşturun. Plan ve haftalık görev raporu model gerektirmez. Üyeler kendi görevlerini, yönetici tüm görevleri özetler. Her hesabın botları ve son yanıtları özeldir. Ekip sohbetinde mesajın başına `@dot` yazın. Yanıt ayrı bir pencerede görünür. Ana ajana aktarılmaz. Soruları yalnızca özel yapay zekâ botları yorumlar.

İsteğe bağlı model için Compose ortamında `KLAS_BOT_URL` (OpenAI uyumlu tam HTTPS chat/completions adresi), `KLAS_BOT_MODEL` ve gerekiyorsa `KLAS_BOT_KEY` tanımlayın. Anahtarı depoya eklemeyin. Proje notları ve görevler sağlayıcıya gönderilir. Hesap başına 12 bot ve İstanbul gününde 30 model çağrısı vardır.

Hesap servisi yaklaşık 30 saniyede bir kontrol eder. Kapanırsa aynı gün kaçırılan saatleri açılışta işler. Önceki günleri tekrar çalıştırmaz. Yarım kalan çalışmayı elle başlatabilirsiniz. Bilgisayar botları yalnızca hatırlatma kaydeder. Yerel işlem için güncel masaüstü uygulamasında `/pc ekle oyun` ile kaydedilmiş kısayol ve kullanıcı onayı gerekir.


Bu kurulum web sürümü içindir. Tek yönetici üye davet eder ve her üyenin mevcut sohbetlerindeki kullanıcı ve ajan metinlerini okuyabilir. Yönetim ekranı üye adına mesaj göndermez, terminal açmaz ve model anahtarlarını listelemez. Sohbetlere yazılan gizli bilgiler yönetici tarafından okunabilir. Silinmiş mesajlar, dosya ekleri ve araç günlükleri yönetici arşivine kopyalanmaz.

## Üye erişimi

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

## İşletim

- Her üye için ayrı ağ, kalıcı proje ve ayar dizinleri, erişim anahtarı ve ajan süreci oluşturulur. Docker soketi paylaşılmaz. Yönetici hesabı yalnızca yönetim paneline girer. Yönetici kod yazmak isterse ayrı bir üye hesabı açabilir.
- Sunucu güncellemesi, geri dönüş ve SQLite yedeği için [kurulum kılavuzuna](KURULUM.md) bakın.
- Eski tek kullanıcılı sohbetler otomatik dağıtılmaz. Bu düzen tarayıcıda ayrı HTTPS adresleri kullanır. Sites demosu, kişisel masaüstü ve doğrudan çalışan `npm run klas` bu giriş katmanını kullanmaz.
- Testler için `node --test team/check.mjs` çalıştırın. Docker bulunan makinede `node team/check-stack.mjs` geçici iki örnek ajan ve gerçek Caddy üzerinden oturum sınırlarını sınar. Üretim verilerinden önce gerçek ajanlarla iki hesap arasında ayrıca kontrol yapın.

