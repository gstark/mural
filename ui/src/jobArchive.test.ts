import { describe, expect, it } from 'vitest'
import { createJobArchive, createZipBytes, jobArchiveFilename, parseJobArchive, readZipBytes } from './jobArchive'
import { DEFAULT_PAPER } from './paper'

describe('jobArchive', () => {
  it('round-trips a full Paper mode job archive including compressed commands and preview PNG', async () => {
    const commands = ['d 15000', 'h 520', 'p0', ...Array.from({ length: 200 }, (_, i) => `${(100 + i * 2).toFixed(1)} ${(250 + (i % 7)).toFixed(1)}`), 'p1', 'p0'].join('\n')
    // 1x1 transparent PNG
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

    const { blob, filename, manifest } = await createJobArchive({
      name: 'IMG_2573 face brightened.png',
      topDistance: 1500,
      paper: {
        ...DEFAULT_PAPER,
        widthMm: 711.2,
        heightMm: 558.8,
        drawArea: { widthMm: 406.4, heightMm: 304.8 },
        topOffsetMm: 251,
      },
      penSpec: { tipWidthMm: 0.8, label: 'Sharpie Fine', inkFlow: 1 },
      speed: 750,
      rendererId: 'rasterZigZag',
      inputType: 'raster',
      commands,
      previewDataUrl: tinyPng,
    })

    expect(filename).toBe('img-2573-face-brightened-1500mm.mural.zip')
    expect(manifest.hasPreview).toBe(true)
    // Deflate should compress repetitive command lines well below raw size.
    expect(blob.size).toBeLessThan(commands.length)

    const loaded = await parseJobArchive(blob)
    expect(loaded.manifest.version).toBe(1)
    expect(loaded.manifest.name).toBe('IMG_2573 face brightened.png')
    expect(loaded.manifest.topDistance).toBe(1500)
    expect(loaded.manifest.paper?.widthMm).toBe(711.2)
    expect(loaded.manifest.paper?.drawArea?.widthMm).toBe(406.4)
    expect(loaded.manifest.paper?.drawArea?.heightMm).toBe(304.8)
    expect(loaded.manifest.paper?.topOffsetMm).toBe(251)
    expect(loaded.manifest.penWidthMm).toBe(0.8)
    expect(loaded.manifest.speed).toBe(750)
    expect(loaded.commands).toBe(commands)
    expect(loaded.previewDataUrl).toBe(tinyPng)
  })

  it('round-trips a Full wall job archive without preview', async () => {
    const commands = 'd 1000\nh 300\np0\n10 10\np1\n100 100\np0'
    const { blob } = await createJobArchive({
      name: 'Wall sketch',
      topDistance: 1208,
      paper: null,
      speed: 650,
      commands,
    })

    const loaded = await parseJobArchive(blob)
    expect(loaded.manifest.paper).toBeNull()
    expect(loaded.manifest.topDistance).toBe(1208)
    expect(loaded.previewDataUrl).toBeNull()
    expect(loaded.commands).toBe(commands)
  })

  it('supports archives re-zipped inside a top-level folder and rejects corrupted archives', async () => {
    const enc = new TextEncoder()
    const nestedZip = await createZipBytes([
      {
        name: 'my-job/manifest.json',
        data: enc.encode(JSON.stringify({ version: 1, name: 'Nested', topDistance: 1400, paper: null, speed: 600 })),
      },
      { name: 'my-job/commands.txt', data: enc.encode('p0\n10 20\np1\n30 40\np0') },
    ])

    const loaded = await parseJobArchive(nestedZip)
    expect(loaded.manifest.name).toBe('Nested')
    expect(loaded.manifest.topDistance).toBe(1400)
    expect(loaded.commands).toContain('10 20')

    // Flip a byte inside the ZIP payload to verify CRC-32 detection.
    const corrupted = nestedZip.slice()
    corrupted[55] ^= 0xff
    await expect(readZipBytes(corrupted)).rejects.toThrow()
  })

  it('round-trips a multi-pass color job archive with all pass files and pen metadata', async () => {
    const pass1 = 'd120.0\nh200\np0\n10 10\np1\n50 50\np0'
    const pass2 = 'd240.0\nh200\np0\n20 20\np1\n80 80\np0'
    const pass3 = 'd310.0\nh200\np0\n30 30\np1\n90 90\np0'

    const { blob, manifest } = await createJobArchive({
      name: 'Color still life',
      topDistance: 1400,
      paper: null,
      speed: 700,
      rendererId: 'copperplateFlow',
      inputType: 'raster',
      commands: pass1,
      layers: [
        {
          id: 'y-0',
          passIndex: 0,
          pen: { id: 'y', name: 'Yellow 04', color: '#f5c400', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', surface: 'paper' },
          role: 'color',
          commands: pass1,
          distance: 120,
          drawDistance: 90,
          penLiftCount: 1,
          commandBytes: pass1.length,
          strokeCount: 1,
        },
        {
          id: 'c-1',
          passIndex: 1,
          pen: { id: 'c', name: 'Cyan Marker', color: '#0093d0', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', surface: 'paper' },
          role: 'wash',
          commands: pass2,
          distance: 240,
          drawDistance: 200,
          penLiftCount: 1,
          commandBytes: pass2.length,
          strokeCount: 1,
        },
        {
          id: 'k-2',
          passIndex: 2,
          pen: { id: 'k', name: 'Black 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, inkType: 'translucent', surface: 'paper' },
          role: 'detail',
          commands: pass3,
          distance: 310,
          drawDistance: 270,
          penLiftCount: 1,
          commandBytes: pass3.length,
          strokeCount: 1,
        },
      ],
    })

    expect(manifest.layers).toHaveLength(3)
    const loaded = await parseJobArchive(blob)
    expect(loaded.layers).not.toBeNull()
    expect(loaded.layers).toHaveLength(3)
    expect(loaded.commands).toBe(pass1)
    expect(loaded.layers![0].pen.name).toBe('Yellow 04')
    expect(loaded.layers![0].pen.color).toBe('#f5c400')
    expect(loaded.layers![1].pen.style).toBe('marker')
    expect(loaded.layers![1].pen.tipWidthMm).toBe(1.5)
    expect(loaded.layers![1].role).toBe('wash')
    expect(loaded.layers![1].commands).toBe(pass2)
    expect(loaded.layers![2].pen.name).toBe('Black 03')
    expect(loaded.layers![2].role).toBe('detail')
    expect(loaded.layers![2].commands).toBe(pass3)
  })

  it('sanitizes filenames cleanly', () => {
    expect(jobArchiveFilename('  My Portrait (v2).PNG ', 1550)).toBe('my-portrait-v2-1550mm.mural.zip')
    expect(jobArchiveFilename('', 1200)).toBe('mural-job-1200mm.mural.zip')
  })
})
