# A night on the ridge

![Moonrise over the lake](ridge.svg)

## Blue hour

At **8:40 PM** the last band of orange slips behind the pines. Set the tripod low enough to catch the reflection.

> [!TIP]
> Magnify a bright star to check focus. Switch to manual focus before the first frame.

## Camera settings

Start with the **24 mm** lens. Take one test frame before the sky goes dark.

| Lens  | Aperture | Exposure |  ISO |
| :---- | :------- | -------: | ---: |
| 14 mm | f/2.8    |     20 s | 1600 |
| 24 mm | f/1.8    |     10 s | 1250 |
| 35 mm | f/2.0    |      8 s |  800 |

### Exposure time

For a quick estimate in seconds, divide 300 by the focal length in millimeters.

$$t = \frac{300}{24} = 12.5\,\mathrm{s}$$

Zoom in on a corner of the frame. If the stars look like dashes, try a shorter exposure.

## Star trails

Keep the camera still between frames. To build a trail, keep the brightest parts of each shot. This example uses Pillow with RGB images of the same size.

```python
from PIL import Image, ImageChops

def stack(first, *rest):
    with Image.open(first) as image:
        sky = image.copy()
    for path in rest:
        with Image.open(path) as frame:
            sky = ImageChops.lighter(sky, frame)
    return sky

stack("01.jpg", "02.jpg").save("trails.png")
```

### Workflow

```mermaid
graph LR
  A[Capture] --> B[Sort frames]
  B --> C[Stack]
  C --> D[Export]
```

## Packing list

- [x] Tripod and remote shutter
- [x] Spare batteries
- [ ] Red headlamp
- [ ] Thermos of tea

## Field notes

**9:15 PM** · A gust rippled the water halfway through the first sequence. Keep the sky from that set.

**10:08 PM** · The breeze died down. For a few minutes the lake held a second sky.

[Back to camera settings](#camera-settings)
