# Klas ekip sunucusu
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
docker compose -f team/runtime/compose.json exec accounts node server.mjs bootstrap
```

Son komut ilk yönetici kodunu yalnızca terminale yazar. Yönetici etkinleşmeden önce tekrar çalıştırırsanız önceki kod geçersiz olur. Etkin bir yöneticinin şifresini değiştirmez. Parola kurtarma henüz yoktur.

1. https://admin.klas.example.org/hesap sayfasında kullanıcınız `admin`. Yeni parolanızı yazın. **İlk girişte hesabı etkinleştir** bölümüne kodu girin.
2. **Üye davet et** ile kullanıcı adı belirleyin. Kişiye kendi adresini ve 24 saatlik kodunu güvenli bir kanaldan iletin. İlk girişinde kendi parolasını belirler. Sonraki girişlerde kod gerekmez.
3. Üye, kendi adresinden **Hesabım** ile çıkış yapar. Oturum süresi sekiz saattir. Açık WebSocket bağlantıları beş dakikaya kadar sürebilir. Oturum kapanması sunucudaki görevi sonlandırmaz.
4. Yönetici **Sohbetleri gör** ile üye seçer. Liste ve mesaj geçmişi sayfalanır.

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

