Making Sense of Private Gardens

Open backyardDashboard/index.html in your browser after extracting the ZIP.
The Home button turns the background map on and off. The map is on by default. The
gallery arrows and dots let you select photos.
The 3D viewer, its texture, and the fallback image are included.

The Interactive dashboard opens with sample bird and scientific data.
To serve the project site and dashboard together on the Raspberry Pi, use:

    python3 dashboard/serve_dashboard.py --project-site

Open http://127.0.0.1:8000/. The dashboard can connect to a local BirdNET-Go
instance and read the sensor database through the supplied Python server.
Use --sensor-db if the database is stored at a different path. Dashboard-only
mode is available without --project-site.

For a hosted site, set data-live-src on .dashboard-embed in index.html to
an HTTPS URL of a separately hosted live dashboard. The remote dashboard
must allow embedding by this site.

Team photos and LinkedIn links

Place the four portraits in website/assets/team/ using jayden-de-just.jpg,
liam-cunningham.jpg, yunsu-jang.jpg and coco-wolfs.jpg, or update each img src
in index.html. Edit the LinkedIn link next to each student's name in
The Team section to update their profile address.

Original project notes

Open index.html in a browser to view the project website. The entry file
is at the project root. Its CSS, JavaScript, photos and fonts are in website/.
The original Raspberry Pi dashboard is a separate application. The notes
below describe how to run it when you have its dashboard/ folder.

Run the dashboard on the Raspberry Pi

Copy the dashboard/ folder into your home directory on the Pi. From its
Terminal, run:

    python3 ~/dashboard/serve_dashboard.py

Keep that Terminal running and open http://127.0.0.1:8000/ in Chromium.
Use the Analytics button on the Garden screen. BirdNET-Go should be running
locally on port 8080. If you set a different port, pass its full address to
the dashboard server with --birdnet.

Show the birds without BirdNET-Go

Open dashboard/garden_visitors_amsterdam_v5.html?demo=1 in your browser, or open
http://127.0.0.1:8000/?demo=1 while the dashboard server is running. Demo
mode shows six illustrated birds with clickable species profiles and a sample
12-hour rain graph. Demo weather works offline.
The regular Garden page also shows sample birds until it gets a live response.
Open Analytics in demo mode for sample detection history, charts and species
profiles. Analytics also falls back to samples when BirdNET-Go is unreachable.

The server is required for the live spectrogram. Its Start spectrogram button
opens the audio feed and starts muted. Audio for saved detections appears on
species profiles when BirdNET-Go has a clip available.

The Garden shows the six most recent BirdNET-Go detections, including repeat
sightings. It updates through the live detection stream and checks for missed
events every 15 seconds. Adjust BIRD_FREQUENCY_SIZE_STEP in
dashboard/scripts/garden-detections.js to change the size increase per
frequency rank. A value of 0 keeps the bird illustrations at their base size.

Live Garden weather comes from Open-Meteo and updates every five minutes. The
browser needs internet access. To use your own garden coordinates, update
WEATHER_LOCATION in dashboard/scripts/garden-weather.js. The graph shows
rain and showers over the next 12 hours with Light, Moderate and Heavy
intensity markers. The clock and chart use Amsterdam time.

Preview edits on the Pi over SSH

With SSH enabled on the Pi, open two PowerShell windows on Windows. Run the
preview server from the project root in the first window.

    python dashboard/serve_dashboard.py --port 8001 --birdnet http://127.0.0.1:18080

In the second window, start the tunnel with your Pi login and IP address.

    ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18080:127.0.0.1:8080 -R 127.0.0.1:8001:127.0.0.1:8001 YOUR_PI_USER@PI_IP

The SSH connection lets the preview use BirdNET-Go on the Pi, including live
audio. Keep both PowerShell windows open. On the Pi, open
http://127.0.0.1:8001/#analytics/summary in Chromium. Press F11 for fullscreen
and use 100% browser zoom to test the 1024 x 600 layout. Reload Chromium after
saving changes on Windows. The dashboard's Refresh button reloads bird data.

Add retro psychedelic artwork

The original ten birds use the existing artwork filenames. For another
species, save its PNG in dashboard/assets/retro_psychedelic with the scientific
name in lowercase and spaces replaced by hyphens, such as turdus-philomelos.png.
Its detections and profile work before artwork is added.
