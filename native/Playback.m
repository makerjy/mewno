#import <AVFoundation/AVFoundation.h>

// Only recorded files resolved by the Rust store reach this player.
int mewno_playback(const char *path, const char *command, double seek, double *position, double *duration) {
    static AVAudioPlayer *player;
    static NSString *loadedPath;
    @synchronized ([AVAudioPlayer class]) {
        NSString *file = [NSString stringWithUTF8String:path];
        NSString *action = [NSString stringWithUTF8String:command];
        if ([action isEqualToString:@"close"]) {
            if ([file isEqual:loadedPath]) { [player stop]; player = nil; loadedPath = nil; }
            return 0;
        }
        if (![file isEqual:loadedPath]) {
            if ([action isEqualToString:@"status"]) return 0;
            AVAudioPlayer *next = [[AVAudioPlayer alloc] initWithContentsOfURL:[NSURL fileURLWithPath:file] error:NULL];
            if (!next) return -1;
            [player stop]; player = next; loadedPath = file;
        }
        if (seek >= 0) player.currentTime = MIN(seek, player.duration);
        if ([action isEqualToString:@"play"] && ![player play]) return -1;
        if ([action isEqualToString:@"pause"]) [player pause];
        if ([action isEqualToString:@"mute"]) player.volume = 0;
        if ([action isEqualToString:@"unmute"]) player.volume = 1;
        *position = player.currentTime;
        *duration = player.duration;
        return player.isPlaying ? 1 : 0;
    }
}
