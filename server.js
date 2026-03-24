const express = require('express');
const cors = require('cors');
const { v2: cloudinary } = require('cloudinary');
const youtubedl = require('yt-dlp-exec');
const path = require('path');
const fs = require('fs/promises');

const app = express();
app.use(cors());
app.use(express.json());

// Serve frontend (index.html) from the repo root.
app.use(express.static(path.join(__dirname)));

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

function validateConfig() {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
    throw new Error('Cloudinary vars (CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET) are required in the environment.');
  }
}

async function cleanupTemporaryFiles(tmpDir) {
  const files = await fs.readdir(tmpDir);
  await Promise.all(files
    .filter((f) => f.startsWith('download-'))
    .map((f) => fs.unlink(path.join(tmpDir, f)).catch(() => {}))
  );
}

async function downloadVideo(url, outputTemplate, tmpDir) {
  const commonOptions = {
    output: outputTemplate,
    restrictFilenames: true,
    noWarnings: true,
    noCheckCertificate: true,
    noPart: true,
    noContinue: true,
    preferFreeFormats: true,
    format: 'bestvideo+bestaudio/best',
    mergeOutputFormat: 'mp4',
  };

  await cleanupTemporaryFiles(tmpDir).catch(() => {});

  try {
    return await youtubedl(url, commonOptions);
  } catch (firstError) {
    console.warn('Primeira tentativa yt-dlp falhou, tentando fallback:', firstError.message);

    if (firstError.stderr && firstError.stderr.includes('HTTP Error 416')) {
      console.log('HTTP 416 detectado, limpando arquivos temporários e tentando novamente sem continuar.');
      await cleanupTemporaryFiles(tmpDir).catch(() => {});
    }

    return await youtubedl(url, {
      ...commonOptions,
      ignoreErrors: true,
      referer: 'https://www.twitch.tv/',
      externalDownloader: 'ffmpeg',
      forceGenericExtractor: true,
    });
  }
}

app.post('/download', async (req, res) => {
  try {
    validateConfig();

    const { url } = req.body;
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ success: false, message: 'Informe um url válido.' });
    }

    const tmpDir = process.env.TMPDIR || process.env.TEMP || process.env.TMP || path.join(__dirname, 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const outputTemplate = path.join(tmpDir, 'download-%(id)s.%(ext)s');

    console.log('Iniciando download:', url);
    await downloadVideo(url, outputTemplate);

    const files = await fs.readdir(tmpDir);
    const downloadedFile = files.find((f) => f.startsWith('download-'));
    if (!downloadedFile) {
      throw new Error('Não foi possível localizar o arquivo baixado.');
    }

    const filePath = path.join(tmpDir, downloadedFile);
    console.log('Arquivo baixado em:', filePath);

    const uploadResult = await cloudinary.uploader.upload(filePath, {
      resource_type: 'video',
      folder: 'twitch-youtube-downloads',
    });

    await fs.unlink(filePath).catch(() => {});

    return res.json({ success: true, data: uploadResult });
  } catch (error) {
    console.error('Erro em /download:', error);
    return res.status(500).json({ success: false, message: error.message || 'Erro desconhecido.' });
  }
});

const port = process.env.PORT || 3001;

const server = app.listen(port, () => {
  console.log(`Servidor rodando em http://localhost:${port}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Porta ${port} já está em uso. Pare o processo que está usando ou configure outra porta: PORT=3001 npm start`);
    process.exit(1);
  }
  throw err;
});
