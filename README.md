# Dou dizhu
Online card game for three players, with bots for empty seats.

## Try it on this computer
    python3 -m pip install -r requirements.txt
    python3 server.py
Open http://localhost:8000. Phones on the same Wi-Fi can use http://<this computer's IP address>:8000.

## Put it online for free (Render)
1. Create a GitHub account and a new repository. Upload everything in this folder: `engine.py`, `bots.py`, `server.py`, `requirements.txt` and the `static` folder must be included.
2. Create a Render account, choose New > Web Service, and connect that repository.
3. Use these settings:
   - Language: Python 3
   - Build command: `pip install -r requirements.txt`
   - Start command: `python server.py`
   - Instance type: Free
   - Health check path (under Advanced): `/healthz`
4. Deploy, then open the `https://....onrender.com` address and share it with your friends.

## Update the live game
1. In the GitHub repository choose Add file > Upload files, drag in everything from this folder again (including `static`), and click Commit changes. Files with the same names are replaced.
2. Render deploys the new version by itself. If it does not, choose Manual Deploy > Deploy latest commit.
Updating restarts the server, which closes any open rooms, so do it between games.

The free server sleeps after 15 minutes with nobody connected and takes about a minute to wake.
Rooms and scores are kept in memory, so they are lost when the server sleeps or restarts.

## iPhone home screen
Open the address in Safari, tap Share, then Add to Home Screen. Invite links open in Safari, so in the
home screen app type the room code instead.

## Tests
    python3 -m unittest discover -s tests
