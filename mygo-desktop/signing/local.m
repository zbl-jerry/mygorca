#import <Foundation/Foundation.h>
#import <Security/Security.h>

// Build-only Security.framework SPI. Never link the signer into Mygorca.
extern const CFStringRef kSecCodeSignerIdentity, kSecCodeSignerIdentifier, kSecCodeSignerFlags;
extern const CFStringRef kSecCodeSignerRequireTimestamp, kSecCodeSignerEntitlements;
extern OSStatus SecCodeSignerCreate(CFDictionaryRef, SecCSFlags, CFTypeRef *);
extern OSStatus SecCodeSignerAddSignatureWithErrors(CFTypeRef, SecStaticCodeRef, SecCSFlags, CFErrorRef *);

enum { embeddedEntitlements = 0xfade7171, generateEntitlementDER = 1 << 9 };

static void check(OSStatus status, const char *step) {
    if (status == errSecSuccess) return;
    NSString *message = CFBridgingRelease(SecCopyErrorMessageString(status, NULL));
    fprintf(stderr, "%s failed (%d) %s\n", step, (int)status, message.UTF8String);
    exit(1);
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 5) return 2;
        NSData *p12 = [NSData dataWithContentsOfFile:@(argv[1])];
        NSString *password = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:NULL];
        if (!p12.length || !password.length) return 2;
        NSDictionary *options = @{
            (__bridge NSString *)kSecImportToMemoryOnly: @YES,
            (__bridge NSString *)kSecImportExportPassphrase: [password stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet]
        };
        CFArrayRef items = NULL;
        check(SecPKCS12Import((__bridge CFDataRef)p12, (__bridge CFDictionaryRef)options, &items), "Import");
        NSArray *identities = CFBridgingRelease(items);
        if (identities.count != 1) return 2;
        id identity = identities[0][(__bridge NSString *)kSecImportItemIdentity];
        if (!identity) return 2;
        NSString *identifier = @(argv[3]);
        NSMutableDictionary *parameters = [@{
            (__bridge NSString *)kSecCodeSignerIdentity: identity,
            (__bridge NSString *)kSecCodeSignerIdentifier: identifier,
            (__bridge NSString *)kSecCodeSignerRequireTimestamp: @NO,
            (__bridge NSString *)kSecCodeSignerFlags: @(kSecCodeSignatureRuntime)
        } mutableCopy];
        if ([identifier isEqualToString:@"com.mygorca.desktop.orcad"]) {
            // Bun JIT and the bundled SQLite dylib have no Apple team identifier.
            NSData *xml = [NSPropertyListSerialization dataWithPropertyList:@{
                    @"com.apple.security.cs.allow-jit": @YES,
                    @"com.apple.security.cs.disable-library-validation": @YES
                } format:NSPropertyListXMLFormat_v1_0 options:0 error:NULL];
            if (!xml.length || xml.length > UINT32_MAX - 8) return 2;
            // Security.framework takes a length-prefixed, big-endian entitlement blob.
            const uint32_t header[] = {CFSwapInt32HostToBig(embeddedEntitlements),
                                       CFSwapInt32HostToBig((uint32_t)xml.length + 8)};
            NSMutableData *blob = [NSMutableData dataWithBytes:header length:sizeof(header)];
            [blob appendData:xml];
            parameters[(__bridge NSString *)kSecCodeSignerEntitlements] = blob;
        }
        CFTypeRef signer = NULL;
        check(SecCodeSignerCreate((__bridge CFDictionaryRef)parameters, generateEntitlementDER, &signer), "Create signer");
        NSURL *url = [NSURL fileURLWithPath:@(argv[4])];
        SecStaticCodeRef code = NULL;
        check(SecStaticCodeCreateWithPath((__bridge CFURLRef)url, 0, &code), "Open code");
        check(SecCodeSignerAddSignatureWithErrors(signer, code, 0, NULL), "Sign");
        CFRelease(code);
        CFRelease(signer);
    }
    return 0;
}
