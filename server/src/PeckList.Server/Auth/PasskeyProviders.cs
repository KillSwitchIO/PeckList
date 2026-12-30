namespace PeckList.Server.Auth;

/// <summary>
/// What a new passkey is called when the person types no name: its provider's, from the AAGUID the
/// authenticator gives ("Bitwarden", "Windows Hello"). Only the well-known ones, from the community
/// list at github.com/passkeydeveloper/passkey-authenticator-aaguids as it stood on 2026-12-16; an
/// authenticator that gives none (all zeros, as security keys asked for no attestation do) or one
/// not here is just "Passkey".
/// </summary>
public static class PasskeyProviders
{
    private static readonly Dictionary<Guid, string> Names = new()
    {
        [new Guid("ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4")] = "Google Password Manager",
        [new Guid("adce0002-35bc-c60a-648b-0b25f1f05503")] = "Chrome on Mac",
        [new Guid("08987058-cadc-4b81-b6e1-30de50dcbe96")] = "Windows Hello",
        [new Guid("9ddd1817-af5a-4672-a2b9-3e3dd95000a9")] = "Windows Hello",
        [new Guid("6028b017-b1d4-4c02-b4b3-afcdafc96bb2")] = "Windows Hello",
        [new Guid("dd4ec289-e01d-41c9-bb89-70fa845d4bf2")] = "iCloud Keychain (Managed)",
        [new Guid("531126d6-e717-415c-9320-3d9aa6981239")] = "Dashlane",
        [new Guid("bada5566-a7aa-401f-bd96-45619a55120d")] = "1Password",
        [new Guid("b84e4048-15dc-4dd0-8640-f4f60813c8af")] = "NordPass",
        [new Guid("0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6")] = "Keeper",
        [new Guid("f3809540-7f14-49c1-a8b3-8f813b225541")] = "Enpass",
        [new Guid("b5397666-4885-aa6b-cebf-e52262a439a2")] = "Chromium Browser",
        [new Guid("771b48fd-d3d4-4f74-9232-fc157ab0507a")] = "Edge on Mac",
        [new Guid("d548826e-79b4-db40-a3d8-11116f7e8349")] = "Bitwarden",
        [new Guid("fbfc3007-154e-4ecc-8c0b-6e020557d7bd")] = "Apple Passwords",
        [new Guid("53414d53-554e-4700-0000-000000000000")] = "Samsung Pass",
        [new Guid("50726f74-6f6e-5061-7373-50726f746f6e")] = "Proton Pass",
        [new Guid("fdb141b2-5d84-443e-8a35-4698c205a502")] = "KeePassXC",
        [new Guid("eaecdef2-1c31-5634-8639-f1cbd9c00a08")] = "KeePassDX",
        [new Guid("b35a26b2-8f6e-4697-ab1d-d44db4da28c6")] = "Zoho Vault",
        [new Guid("b78a0a55-6ef8-d246-a042-ba0f6d55050c")] = "LastPass",
        [new Guid("d3452668-01fd-4c12-926c-83a4204853aa")] = "Microsoft Password Manager",
    };

    /// <summary>The provider's name, or null when it is not one of these.</summary>
    public static string? NameOf(Guid aaguid) => Names.GetValueOrDefault(aaguid);
}
