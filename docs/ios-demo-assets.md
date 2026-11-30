# iOS demo event: media sources

The app ships a sample wedding, "John & Sarah (demo)", that anyone can open
from the home screen. Its photos and videos are files in the app
(`ios/Moments/Demo/Media/`); nothing is fetched from the network.

## Licence

All stock photos and videos below come from [Pexels](https://www.pexels.com)
under the [Pexels licence](https://www.pexels.com/license/): free to use,
attribution not required, modification allowed. The licence does not allow
selling unaltered copies or implying that the people shown endorse a product,
so the event is named "(demo)", its screen carries a "Demo event" line, and the
files are not offered on their own. The people in them are strangers shown
under made-up names: replace a photo if that ever becomes a concern.

The files were resized (photos to 1400 px on the long edge with a 480 px
thumbnail; videos to 540x960, at most 6 s, no audio) and their metadata was
removed.

`demo-cover.jpg` is not stock: it was generated with OpenAI's
`gpt-image-2.6` for this app.

## Photos

| File | Author | Source |
| --- | --- | --- |
| `demo-photo-01` | Ayşenur | https://www.pexels.com/photo/newlyweds-holding-hands-in-dance-18220880/ |
| `demo-photo-02` | Tima Miroshnichenko | https://www.pexels.com/photo/close-up-shot-of-hands-having-a-toast-using-a-glass-of-champagne-5834736/ |
| `demo-photo-03` | Jonathan Borba | https://www.pexels.com/photo/tables-for-celebration-in-garden-19986477/ |
| `demo-photo-04` | Helena Jankovičová Kováčová | https://www.pexels.com/photo/bride-holding-a-bouquet-of-flowers-10268398/ |
| `demo-photo-05` | Aşkın polat | https://www.pexels.com/photo/rustic-dining-setup-with-elegant-ambiance-30742031/ |
| `demo-photo-06` | Ayşenur | https://www.pexels.com/photo/newlyweds-dancing-on-wedding-18220890/ |
| `demo-photo-07` | Jonathan Borba | https://www.pexels.com/photo/wedding-cake-on-table-19870076/ |
| `demo-photo-08` | Vadim Malitskii | https://www.pexels.com/photo/cozy-candlelit-table-centerpiece-with-warm-glow-31500228/ |
| `demo-photo-09` | Alexander Mass | https://www.pexels.com/photo/close-up-of-couple-dancing-indoors-33941931/ |
| `demo-photo-10` | Agung Pandit Wiguna | https://www.pexels.com/photo/couple-hands-holding-glasses-of-champagne-26811989/ |
| `demo-photo-11` | Gül Işık | https://www.pexels.com/photo/elegant-table-setting-with-candlelight-and-flowers-37818474/ |
| `demo-photo-12` | The Visionary Vows | https://www.pexels.com/photo/elegant-evening-wedding-reception-decor-34079361/ |

## Videos

| File | Author | Source |
| --- | --- | --- |
| `demo-video-01` | Mudassir Ali | https://www.pexels.com/video/person-holding-sparklers-2301284/ |
| `demo-video-02` | Taryn Elliott | https://www.pexels.com/video/boomerang-video-of-pouring-drink-6314332/ |
| `demo-video-03` | Alexey Chudin | https://www.pexels.com/video/a-champagne-glass-with-a-sparkler-on-top-19701855/ |

## Replacing a file

Keep the file names (`DemoContent.items` refers to them) and the three files
per video (`.mp4`, `-poster.jpg`, `-thumb.jpg`) or two per photo (`.jpg`,
`-thumb.jpg`). `DemoMediaTests.everySampleMomentHasItsFilesInTheApp` fails when
one is missing. Update the table above in the same change.
